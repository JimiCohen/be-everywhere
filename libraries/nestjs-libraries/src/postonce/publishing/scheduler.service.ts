import { Injectable } from '@nestjs/common';
import { hostname } from 'os';
import { AlertDispatcher } from '../alerts/alert-dispatcher';
import { AlertSendersService, vapidConfig } from '../alerts/alert-senders.service';
import { AlertsRepository } from '../alerts/alerts.repository';
import { isPushServiceEndpoint, nextOpenSlot } from '../alerts/alerts';
import { ConnectionsService } from '../connections/connections.service';
import { TokenScheduler } from '../connections/token-plan';
import { getProfile } from '../profiles';
import { AdapterRegistry } from './adapter';
import { livePublishAdapters } from './adapters';
import { ssrfSafeHttp, UpstreamGatewayService } from './adapters/upstream.gateway';
import { TwitterApiXReader } from './adapters/x.reader';
import type { Schedule } from './wall-clock';
import { PublishingEngine } from './engine';
import { PreflightRunner } from './preflight';
import { PreflightChecksService } from './preflight-checks.service';
import { afterReview } from '../account/review-workspace';
import { PublishingRepository } from './publishing.repository';
import { RECONCILER_RUN, schedulerHealth } from './reconciler-schedule';
import { taskQueueFor, type PostOnceReconcileActivityResult, type PostOnceTickResult } from './workflow-args';

/**
 * Publish adapters by platform. Phase 5 registers Bluesky, X, LinkedIn,
 * Mastodon and Telegram; a due target on any other platform goes to
 * needs_attention with a plain reason instead of pretending to publish.
 */
@Injectable()
export class PostOnceAdapters extends AdapterRegistry {
  constructor(gateway: UpstreamGatewayService) {
    super(livePublishAdapters(gateway, ssrfSafeHttp, new TwitterApiXReader()), (platform) => getProfile(platform)?.displayName);
  }
}

export const appUrl = () => (process.env.FRONTEND_URL || '').replace(/\/$/, '');

/** The scheduler's entry points for Temporal activities and the Failure centre. */
@Injectable()
export class PostOnceSchedulerService {
  private readonly engine: PublishingEngine;

  constructor(
    private _publishing: PublishingRepository,
    private _preflightChecks: PreflightChecksService,
    private _connections: ConnectionsService,
    private _alerts: AlertsRepository,
    private _senders: AlertSendersService,
    private _adapters: PostOnceAdapters,
  ) {
    this.engine = new PublishingEngine({
      store: _publishing,
      adapters: _adapters,
      workerId: `${hostname()}:${process.pid}`,
      baseUrl: appUrl(),
    });
  }

  async reconcileTick(): Promise<PostOnceReconcileActivityResult> {
    const started = new Date();
    try {
      const r = await this.engine.reconcile(100);
      await this._publishing.recordRun(RECONCILER_RUN, started, true, r.errors.length ? `${r.errors.length} target(s) failed in this run` : undefined);
      return {
        dispatch: r.dispatch.map((t) => ({ targetId: t.id, organizationId: t.organizationId, taskQueue: taskQueueFor(t.platform) })),
        recovered: r.recovered,
        errors: r.errors.length,
      };
    } catch (e) {
      // the run did not complete: the heartbeat is not refreshed, so the staleness alarm can fire
      await this._publishing.recordRun(RECONCILER_RUN, started, false, e instanceof Error ? e.message : String(e)).catch(() => undefined);
      throw e;
    }
  }

  async publish(targetId: string) {
    return this.engine.publish(targetId);
  }

  async verify(targetId: string) {
    const r = await this.engine.verify(targetId);
    return { status: r.state ?? 'missing' };
  }

  async preflightTick(): Promise<PostOnceTickResult> {
    const r = await new PreflightRunner({
      store: this._publishing,
      checker: this._preflightChecks,
      adapters: this._adapters,
      baseUrl: appUrl(),
    }).tick();
    return { checked: r.checked, failed: r.failed, errors: r.errors.length };
  }

  async tokenTick(): Promise<PostOnceTickResult> {
    const r = await new TokenScheduler({ store: this._connections, baseUrl: appUrl() }).tick();
    return { refreshed: r.refreshed, alerted: r.alerted, skipped: r.skipped, errors: r.errors.length };
  }

  async alertsTick(): Promise<PostOnceTickResult> {
    return new AlertDispatcher({ outbox: this._alerts, senders: this._senders }).tick();
  }

  /** Failure centre: retry now. */
  retry(organizationId: string, targetId: string, userId: string) {
    return this.engine.retry(organizationId, targetId, `user:${userId}`);
  }

  /** Failure centre: move to the account's next open posting slot (AR-2.14). */
  async reschedule(organizationId: string, targetId: string, userId: string) {
    const facts = await this._publishing.slotFacts(organizationId, targetId);
    if (!facts) return null;
    let postingTimes: { time: number }[] = [];
    try {
      const parsed = JSON.parse(facts.integration.postingTimes);
      if (Array.isArray(parsed)) postingTimes = parsed;
    } catch {
      postingTimes = [];
    }
    const now = new Date();
    const taken = await this._publishing.listUpcomingDueAts(facts.integrationId, now);
    let slot: Schedule;
    try {
      slot = nextOpenSlot({ postingTimes, timeZone: facts.timeZone || 'UTC', now, taken });
    } catch {
      // no free posting time in the search window
      return null;
    }
    // D-208: no free time before a review account's last day
    if (afterReview(organizationId, slot.dueAt, process.env)) return null;
    const ok = await this.engine.reschedule(organizationId, targetId, slot, `user:${userId}`);
    return ok ? { localTime: slot.localTime, timeZone: slot.timeZone, dueAt: slot.dueAt.toISOString() } : null;
  }

  /** Failure centre: the owner gives the post up; it is never sent. */
  skip(organizationId: string, targetId: string, userId: string) {
    return this.engine.skip(organizationId, targetId, `user:${userId}`);
  }

  /** Schedule: the owner calls off a post that is still waiting (D-171). */
  cancel(organizationId: string, targetId: string, userId: string) {
    return this.engine.cancel(organizationId, targetId, `user:${userId}`);
  }

  /** A removed channel takes its waiting posts with it (D-170); left alone they would raise alarms and fail at their time. */
  async cancelForChannel(organizationId: string, integrationId: string) {
    for (const { id } of await this._publishing.listWaiting(organizationId, integrationId)) {
      await this.engine.cancel(organizationId, id, 'channel removed');
    }
  }

  /** Failure centre: the owner confirms the post is live. */
  markDone(organizationId: string, targetId: string, userId: string) {
    return this.engine.markDoneManually(organizationId, targetId, `user:${userId}`);
  }

  async listFailures(organizationId: string) {
    const rows = await this._publishing.listFailures(organizationId);
    return rows.map((r) => {
      const last = r.attempts[0];
      const fields = (r.variant.fields ?? {}) as Record<string, unknown>;
      const caption = typeof fields.caption === 'string' ? fields.caption : r.variant.composedPost.masterCaption;
      return {
        id: r.id,
        state: r.state,
        platform: r.integration.providerIdentifier,
        platformName: this._adapters.displayName(r.integration.providerIdentifier),
        account: { name: r.integration.name, picture: r.integration.picture },
        caption,
        dueAt: r.dueAt?.toISOString() ?? null,
        localTime: r.localTime,
        timeZone: r.timeZone,
        reason: last?.reason ?? null,
        userHint: last?.userHint ?? null,
        httpStatus: last?.httpStatus ?? null,
        // the channel is flagged until it is reconnected, so the screen can link to where that is done (AR-3.4)
        reconnect: r.integration.refreshNeeded,
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  /** Web push (AR-2.8): the public VAPID key, or null when push is not set up on this server. */
  pushKey() {
    return { publicKey: vapidConfig()?.publicKey ?? null };
  }

  async pushStatus(organizationId: string, userId: string) {
    return { devices: await this._alerts.countPushSubscriptions(organizationId, userId) };
  }

  /** false when the endpoint is not a browser push service or belongs to someone else (nothing is saved). */
  async subscribePush(organizationId: string, userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    if (!isPushServiceEndpoint(sub.endpoint)) return false;
    return this._alerts.savePushSubscription(organizationId, userId, sub.endpoint, { p256dh: sub.keys.p256dh, auth: sub.keys.auth });
  }

  unsubscribePush(organizationId: string, userId: string, endpoint: string) {
    return this._alerts.deletePushSubscriptionByEndpoint(organizationId, userId, endpoint);
  }

  /** Only ok, last run time and age: no organization data (public endpoint). */
  async schedulerHealth() {
    const run = await this._publishing.getRun(RECONCILER_RUN);
    return schedulerHealth(run?.lastRunAt ?? null, new Date());
  }
}
