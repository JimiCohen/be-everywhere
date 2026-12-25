import { Injectable } from '@nestjs/common';
import { getProfile } from '../profiles';
import { PostOnceAdapters } from '../publishing/scheduler.service';
import { CLAIMABLE_STATES } from '../publishing/states';
import { VoiceProfileService } from '../voice/voice-profile.service';
import { HandleMapService } from '../handles/handle-map.service';
import { planSchedule, type ScheduleInput, type SchedulePlan } from './schedule.plan';
import { ScheduleRepository } from './schedule.repository';

export type ScheduleResult = { plan: SchedulePlan; created: { composedPostId: string; targets: { id: string; integrationId: string }[] } | null };

/** Schedule flow (Phase 5, Phase 2b): check, then schedule text posts the owner approved, on the platforms with a live publisher (AR-5.3, X-7). */
@Injectable()
export class ScheduleService {
  constructor(
    private _repository: ScheduleRepository,
    private _adapters: PostOnceAdapters,
    private _voice: VoiceProfileService,
    private _handles: HandleMapService,
  ) {}

  async check(organizationId: string, input: ScheduleInput, requireApproval = false): Promise<SchedulePlan> {
    const channels = await this._repository.channels(organizationId, input.variants.map((v) => v.integrationId));
    return planSchedule(input, channels, {
      now: new Date(),
      canPublish: (platform) => !!this._adapters.get(platform),
      voice: (await this._voice.get(organizationId)).rules,
      knownHandles: ((map) => (platform: string) => map(platform).knownHandles)(await this._handles.forOrganization(organizationId)),
      requireApproval,
    });
  }

  /** Runs every check again on the server; nothing is written unless all of them pass. */
  async schedule(organizationId: string, userId: string, input: ScheduleInput): Promise<ScheduleResult> {
    const plan = await this.check(organizationId, input, true);
    if (!plan.ok || !plan.schedule) return { plan, created: null };
    const created = await this._repository.create(organizationId, userId, plan.schedule, plan.variants, input.masterCaption);
    if (!created) {
      return { plan: { ...plan, ok: false, problems: ['This text is already scheduled on one of these channels at that time.'] }, created: null };
    }
    return { plan, created };
  }

  /** Channels for the Schedule screen; `canPublish` comes from the registered adapters, so the screen keeps no platform list. */
  async channels(organizationId: string) {
    const rows = await this._repository.channels(organizationId);
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      picture: c.picture,
      platform: c.platform,
      platformName: this._adapters.displayName(c.platform),
      canPublish: !!this._adapters.get(c.platform),
      ready: !c.disabled && !c.refreshNeeded && !c.inBetweenSteps,
      // the fold for the preview, only where the profile has a sourced value
      fold: { chars: getProfile(c.platform)?.caption.foldChars?.value ?? null, lines: getProfile(c.platform)?.caption.foldLines?.value ?? null },
    }));
  }

  async list(organizationId: string) {
    const rows = await this._repository.list(organizationId);
    return rows.map((r) => {
      const fields = (r.variant.fields ?? {}) as Record<string, unknown>;
      const last = r.attempts[0];
      // waiting for another try, not for its first one
      const waitsForRetry = (CLAIMABLE_STATES as readonly string[]).includes(r.state) && r.retryAt !== null;
      return {
        id: r.id,
        postId: r.postId,
        state: r.state,
        platform: r.integration.providerIdentifier,
        platformName: this._adapters.displayName(r.integration.providerIdentifier),
        account: { name: r.integration.name, picture: r.integration.picture },
        caption: typeof fields.caption === 'string' ? fields.caption : '',
        dueAt: r.dueAt?.toISOString() ?? null,
        localTime: r.localTime,
        timeZone: r.timeZone,
        permalink: r.permalink,
        verifiedAt: r.verifiedAt?.toISOString() ?? null,
        costUsd: Number(r.variant.costEstimateUsd ?? 0),
        reason: last?.reason ?? null,
        // an earlier try reached the platform or may have (AR-2.13)
        mayBeLive: !!r.externalId || r._count.attempts > 0,
        // by itself after an error, or now because the owner pressed retry: Retry sets the try count back to zero
        retry: waitsForRetry ? this.retryKind(r.attemptCount) : null,
      };
    });
  }

  private retryKind(attemptCount: number): 'automatic' | 'now' {
    return attemptCount > 0 ? 'automatic' : 'now';
  }

  /** Estimated platform spend for posts due this calendar month (UTC), per platform. */
  async monthCost(organizationId: string, now = new Date()) {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const byPlatform = await this._repository.cost(organizationId, from, to);
    const totalUsd = Math.round(Object.values(byPlatform).reduce((a, b) => a + b, 0) * 10_000) / 10_000;
    return { from, to, totalUsd, byPlatform };
  }
}
