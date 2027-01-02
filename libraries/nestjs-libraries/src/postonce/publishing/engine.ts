import { randomUUID } from 'crypto';
import { failureAlerts } from '../alerts/alerts';
import type { AdapterLookup, LookupResult, PublishAdapter, PublishRequest, PublishResult, VerifyResult } from './adapter';
import { MAX_TRANSIENT_ATTEMPTS, backoffMs, classifyThrown, contentChanged, scrubRaw, type PublishFailure, type RawResponse } from './errors';
import { CLAIMABLE_STATES, assertTransition, type TargetState } from './states';
import { MAY_BE_LIVE, type AttemptOutcome, type PublishingStore, type TargetRecord, type TransitionInput } from './store';
import type { Schedule } from './wall-clock';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * The publishing engine (AR-2.1, 2.3, 2.6, 2.7, 2.9, 2.10, 2.12, 2.13).
 * Postgres (the store) decides; Temporal only calls `reconcile`, `publish` and
 * `verify`. Every platform call happens under a claim whose start is recorded
 * first, so a crash can always be told apart from "never sent".
 */

/** Scheduler policy: how long one claim may hold a target. Publish activities time out well before it. */
export const DEFAULT_LEASE_MS = 10 * 60_000;
/** Scheduler policy: how long a published post may stay without a live permalink before the owner is asked. */
export const VERIFY_WINDOW_MS = 30 * 60_000;
/** Scheduler policy: a post is never sent more than this long after its time, or after the owner asked for a retry (D-164). */
export const LATE_LIMIT_MS = 30 * 60_000;
const LATE_LIMIT_MINUTES = LATE_LIMIT_MS / 60_000;

export type PublishStatus = 'not_claimed' | 'claim_lost' | 'published' | 'processing' | 'retry_scheduled' | 'failed' | 'needs_attention';

export interface EngineDeps {
  store: PublishingStore;
  adapters: AdapterLookup;
  clock?: () => Date;
  random?: () => number;
  /** identifies the worker process in claims and the transition log */
  workerId: string;
  /** public app URL for alert links */
  baseUrl: string;
}

export interface ReconcileResult {
  dispatch: { id: string; organizationId: string; platform: string }[];
  recovered: number;
  verifiedChecked: number;
  /** per-target errors; one target failing never stops the tick (AR-2.12) */
  errors: { targetId: string; message: string }[];
}


/** What a stopped post offers: the buttons of the Failure centre, by their names. */
const STOPPED_HINT = 'Retry now to post it anyway, or move it to the next open slot.';

const UNCLEAR_HINT = (name: string) => `Check your ${name} profile first. If the post is there, mark it as posted; if not, retry.`;

/** After a retry that was not sent, because the platform still cannot say. A later retry can work when the platform answers again. */
const STILL_UNCLEAR_HINT = (name: string) =>
  `Check your ${name} profile first. If the post is there, mark it as posted. If not, retry later, or skip this post and write it again in Schedule: ${BRAND.name} does not send it a second time while ${name} cannot say.`;

/** The platform can never say whether the post is there, so Retry would only come back to this. */
const NEVER_CLEAR_HINT = (name: string) =>
  `Check your ${name} profile first. If the post is there, mark it as posted. If not, skip this post and write it again in Schedule: ${BRAND.name} cannot look for it on ${name}, so it does not send it a second time.`;

/** the platform refused the token, so it could not be asked: after a reconnect it can, and a retry asks first */
const RECONNECT_HINT = (name: string) => `Reconnect your ${name} account, then retry: ${BRAND.name} looks for the post there before it sends anything.`;

const hintFor = (found: { never?: boolean; reconnect?: boolean }, name: string) =>
  found.never ? NEVER_CLEAR_HINT(name) : found.reconnect ? RECONNECT_HINT(name) : undefined;

export class PublishingEngine {
  private readonly store: PublishingStore;
  private readonly adapters: AdapterLookup;
  private readonly clock: () => Date;
  private readonly random: () => number;
  private readonly actor: string;

  constructor(private readonly deps: EngineDeps) {
    this.store = deps.store;
    this.adapters = deps.adapters;
    this.clock = deps.clock ?? (() => new Date());
    this.random = deps.random ?? Math.random;
    this.actor = `worker:${deps.workerId}`;
  }

  private refusal(t: TargetRecord, name: string) {
    if (t.approvalStatus !== null && t.approvalStatus !== 'approved') {
      return {
        code: 'not_approved',
        note: `approval status ${t.approvalStatus}`,
        reason: `This ${name} post is not approved, so ${BRAND.name} did not publish it.`,
        userHint: 'Skip this post, then write it again in Schedule and approve it there.',
      };
    }
    if (!t.variantEnabled) {
      return {
        code: 'variant_disabled',
        note: 'platform version turned off',
        reason: `${name} is turned off for this post, so ${BRAND.name} did not publish it.`,
        userHint: `Skip this post. To post it on ${name} after all, write it again in Schedule.`,
      };
    }
    return null;
  }

  private request(t: TargetRecord): PublishRequest {
    return {
      targetId: t.id,
      organizationId: t.organizationId,
      integrationId: t.integrationId,
      postId: t.postId,
      idempotencyKey: t.idempotencyKey,
      approvedContentHash: t.approvedContentHash,
    };
  }

  /** AR-5.3: an approval binds to the content hash; anything changed since (or that cannot be checked) is refused. */
  private async contentRefusal(t: TargetRecord, adapter: PublishAdapter, name: string) {
    if (t.approvedContentHash === null && t.approvalStatus !== 'approved') return null;
    let current: string | null = null;
    let note = t.approvedContentHash === null ? 'approved without a content hash' : 'content changed after approval';
    if (t.approvedContentHash === null) {
      // nothing to compare with: the approval cannot be tied to what would be sent
    } else if (!adapter.contentHash) {
      note = 'adapter cannot check the approved content';
    } else {
      try {
        current = await adapter.contentHash(this.request(t));
      } catch (e) {
        note = `content could not be read: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (current !== null && current === t.approvedContentHash) return null;
    return { ...contentChanged(name), note };
  }

  private async move(input: TransitionInput): Promise<boolean> {
    assertTransition(input.from, input.to);
    return this.store.transition({ ...input, raw: input.raw ? scrubRaw(input.raw) : undefined, attempt: input.attempt && { ...input.attempt, raw: input.attempt.raw ? scrubRaw(input.attempt.raw) : undefined } });
  }

  private alertsFor(t: TargetRecord, eventKey: string, reason: string, userHint: string, reconnect: boolean, kind: 'publish_failed' | 'needs_attention') {
    return failureAlerts({
      target: t,
      platformName: this.adapters.displayName(t.platform),
      reason,
      userHint,
      reconnect,
      baseUrl: this.deps.baseUrl,
      eventKey,
      kind,
    });
  }

  private async lookup(adapter: PublishAdapter, req: PublishRequest): Promise<LookupResult> {
    try {
      const found = await adapter.lookup(req);
      // two posts of a channel can have the same words: one that belongs to another target says nothing about this one
      if (found.kind === 'found' && (await this.store.heldByOther(req, found))) return { kind: 'not_found', certain: false, raw: { code: 'belongs_to_other_post' } };
      return found;
    } catch (e) {
      const { reconnect } = classifyThrown(e, this.adapters.displayName(adapter.platform));
      return { kind: 'not_found', certain: false, reconnect, raw: { code: 'lookup_failed', body: e instanceof Error ? e.message : String(e) } };
    }
  }

  /** Claim one due target and publish it. Safe to call from any number of workers at once (AR-2.3). */
  async publish(targetId: string): Promise<{ status: PublishStatus }> {
    const peek = await this.store.get(targetId);
    if (!peek) return { status: 'not_claimed' };
    const adapter = this.adapters.get(peek.platform);
    // the last attempt that reached the platform: one stopped before any call (a crash, a refusal, the late limit) must not hide an unclear one
    const previous = await this.store.lastPlatformAttempt(targetId);
    const now = this.clock();
    const claimId = `${this.deps.workerId}:${randomUUID()}`;
    const claimed = await this.store.claim(targetId, claimId, now, new Date(now.getTime() + (adapter?.leaseMs ?? DEFAULT_LEASE_MS)), this.actor);
    if (!claimed) return { status: 'not_claimed' };
    const { target, attemptId } = claimed;
    const name = this.adapters.displayName(target.platform);

    // AR-5.2: checked on the claimed row, before any platform call
    const refusal = this.refusal(target, name);
    if (refusal) {
      await this.move({
        targetId,
        from: 'publishing',
        to: 'needs_attention',
        actor: this.actor,
        claimId,
        releaseClaim: true,
        note: refusal.note,
        raw: { code: refusal.code },
        attempt: { attemptId, outcome: 'refused', raw: { code: refusal.code }, reason: refusal.reason, userHint: refusal.userHint, retryable: false },
        alerts: this.alertsFor(target, attemptId, refusal.reason, refusal.userHint, false, 'needs_attention'),
      });
      return { status: 'needs_attention' };
    }

    if (!adapter) {
      const reason = `${BRAND.name} cannot publish to ${name} yet.`;
      const userHint = 'Post it yourself and mark it as posted, or skip it. Automatic publishing to this platform is not built yet.';
      await this.move({
        targetId,
        from: 'publishing',
        to: 'needs_attention',
        actor: this.actor,
        claimId,
        releaseClaim: true,
        note: 'no publisher registered for this platform',
        raw: { code: 'no_adapter' },
        attempt: { attemptId, outcome: 'no_adapter', raw: { code: 'no_adapter' }, reason, userHint, retryable: false },
        alerts: this.alertsFor(target, attemptId, reason, userHint, false, 'needs_attention'),
      });
      return { status: 'needs_attention' };
    }

    const changed = await this.contentRefusal(target, adapter, name);
    if (changed) {
      await this.move({
        targetId,
        from: 'publishing',
        to: 'needs_attention',
        actor: this.actor,
        claimId,
        releaseClaim: true,
        note: changed.note,
        raw: { code: changed.code },
        attempt: { attemptId, outcome: 'refused', raw: { code: changed.code }, reason: changed.reason, userHint: changed.userHint, retryable: false },
        alerts: this.alertsFor(target, attemptId, changed.reason, changed.userHint, false, 'needs_attention'),
      });
      return { status: 'needs_attention' };
    }

    const req = this.request(target);

    // The post may already be on the platform: ask before sending again (AR-2.13).
    // That covers an unclear previous attempt, and any target that already has a platform ID
    // (published but never verified, then retried from the Failure centre).
    const mayBeLive = !!target.externalId || (!!previous?.outcome && MAY_BE_LIVE.includes(previous.outcome));
    if (mayBeLive) {
      // The stored ID is from the last call only when that call answered. After one that did not, it can
      // belong to an earlier, failed post: "not there" about that one says nothing about this one.
      const answered = !!previous?.outcome && previous.outcome !== 'unknown';
      const found = await this.lookup(adapter, { ...req, ...(answered && target.externalId ? { externalId: target.externalId } : {}) });
      if (found.kind === 'found') {
        return this.applyResult(target, claimId, attemptId, { kind: 'published', externalId: found.externalId, permalink: found.permalink, raw: found.raw }, adapter, 'found on the platform before retrying');
      }
      if (!found.certain) {
        return this.unclear(target, claimId, attemptId, found.raw, 'publishing', false, hintFor(found, name) ?? STILL_UNCLEAR_HINT(name), undefined, found.reconnect);
      }
    }

    // D-164: a post is not sent late by surprise. Checked after the lookup above, so a post that is already live is still found.
    const limit = this.lateLimit(target);
    if (limit && this.clock() > limit.sendBy) {
      const reason = `${BRAND.name} could not send this ${name} post within ${LATE_LIMIT_MINUTES} minutes of ${limit.since}, so it did not send it late.`;
      await this.move({
        targetId,
        from: 'publishing',
        to: 'failed',
        actor: this.actor,
        claimId,
        releaseClaim: true,
        note: `not sent: more than ${LATE_LIMIT_MINUTES} minutes after ${limit.since}`,
        raw: { code: 'too_late' },
        attempt: { attemptId, outcome: 'refused', raw: { code: 'too_late' }, reason, userHint: STOPPED_HINT, retryable: false },
        alerts: this.alertsFor(target, attemptId, reason, STOPPED_HINT, false, 'publish_failed'),
      });
      return { status: 'failed' };
    }

    let lost = false;
    const sending = async () => {
      lost = !(await this.store.markCallStarted(targetId, claimId, attemptId, this.clock()));
      return !lost;
    };
    if (!adapter.preparesFirst && !(await sending())) return { status: 'claim_lost' };

    let result: PublishResult;
    try {
      result = await adapter.publish(req, sending);
    } catch (e) {
      result = { kind: 'failed', failure: classifyThrown(e, name) };
    }
    if (lost) return { status: 'claim_lost' };
    return this.applyResult(target, claimId, attemptId, result, adapter);
  }

  /** The last instant this target may still be sent (D-164): its time, or the owner's later retry, plus the late limit. Null when it has neither. */
  private lateLimit(t: TargetRecord): { sendBy: Date; since: string } | null {
    const due = t.dueAt?.getTime() ?? 0;
    const asked = t.retryRequestedAt?.getTime() ?? 0;
    if (!due && !asked) return null;
    return { sendBy: new Date(Math.max(due, asked) + LATE_LIMIT_MS), since: asked > due ? 'your retry' : 'its time' };
  }

  private async unclear(t: TargetRecord, claimId: string | undefined, attemptId: string | undefined, raw: RawResponse, from: TargetState, mayStillLand = false, hint = UNCLEAR_HINT(this.adapters.displayName(t.platform)), refusal?: string, reconnect = false) {
    const name = this.adapters.displayName(t.platform);
    const reason = mayStillLand
      ? `${refusal ?? `The attempt to post to ${name} was interrupted.`} ${name} has no post from it yet, but it may still appear.`
      : refusal
        ? `${refusal} ${BRAND.name} cannot tell whether ${name} published it all the same.`
        : `${BRAND.name} cannot tell whether ${name} published this post.`;
    const userHint = mayStillLand ? `Check your ${name} profile in a few minutes. If the post is there, mark it as posted; if not, retry.` : hint;
    await this.move({
      targetId: t.id,
      from,
      to: 'needs_attention',
      actor: this.actor,
      claimId,
      releaseClaim: true,
      raw,
      ...(attemptId ? { attempt: { attemptId, outcome: 'unknown' as const, raw, reason, userHint, retryable: false } } : {}),
      alerts: this.alertsFor(t, attemptId ?? `lease:${t.claimedAt?.toISOString()}`, reason, userHint, reconnect, 'needs_attention'),
    });
    return { status: 'needs_attention' as const };
  }

  private async applyResult(
    t: TargetRecord,
    claimId: string,
    attemptId: string,
    result: PublishResult,
    adapter: PublishAdapter,
    note?: string,
  ): Promise<{ status: PublishStatus }> {
    const now = this.clock();
    if (result.kind === 'published' || result.kind === 'processing') {
      const to = result.kind;
      const ok = await this.move({
        targetId: t.id,
        from: 'publishing',
        to,
        actor: this.actor,
        claimId,
        releaseClaim: true,
        note,
        raw: result.raw,
        patch: { externalId: result.externalId, publishedAt: now, ...(result.kind === 'published' && result.permalink ? { permalink: result.permalink } : {}) },
        attempt: { attemptId, outcome: to, raw: result.raw, retryable: false },
      });
      if (!ok) return this.lateResult(t, attemptId, result);
      return { status: to };
    }

    const f = result.failure;
    if (f.mayHavePosted) {
      const found = await this.lookup(adapter, this.request(t));
      if (found.kind === 'found') {
        return this.applyResult(t, claimId, attemptId, { kind: 'published', externalId: found.externalId, permalink: found.permalink, raw: found.raw }, adapter, 'found on the platform after an unclear error');
      }
      if (!found.certain) return this.unclear(t, claimId, attemptId, f.raw, 'publishing', false, hintFor(found, this.adapters.displayName(t.platform)), f.class === 'permanent' ? f.reason : undefined, found.reconnect);
      // Refused, but this platform's refusals do not prove that nothing went out: it may still appear, and sending again is for a person to decide.
      if (f.class === 'permanent') return this.unclear(t, claimId, attemptId, f.raw, 'publishing', true, undefined, f.reason);
      // certainly absent: a normal transient retry, marked unknown so the next claim asks again first
      return this.retryOrFail(t, claimId, attemptId, f, 'unknown', now);
    }
    return this.retryOrFail(t, claimId, attemptId, f, f.class, now);
  }

  private async retryOrFail(t: TargetRecord, claimId: string, attemptId: string, f: PublishFailure, outcome: AttemptOutcome, now: Date) {
    const limit = this.lateLimit(t);
    const retryAt = new Date(now.getTime() + backoffMs(t.attemptCount, this.random, f.retryAfterSec));
    // D-164: no automatic retry that would send the post past the late limit
    const canRetry = f.class === 'transient' && t.attemptCount < MAX_TRANSIENT_ATTEMPTS;
    const tooLate = canRetry && !!limit && retryAt > limit.sendBy;
    if (canRetry && !tooLate) {
      const ok = await this.move({
        targetId: t.id,
        from: 'publishing',
        to: 'scheduled',
        actor: this.actor,
        claimId,
        releaseClaim: true,
        note: `transient error, retry at ${retryAt.toISOString()}`,
        raw: f.raw,
        patch: { retryAt },
        attempt: { attemptId, outcome, raw: f.raw, reason: f.reason, userHint: f.userHint, retryable: true },
      });
      if (!ok) await this.store.finishAttempt({ attemptId, outcome, raw: scrubRaw(f.raw), reason: f.reason, userHint: f.userHint, retryable: true });
      return { status: 'retry_scheduled' as const };
    }
    let reason = f.reason;
    if (tooLate && limit) {
      reason = `${f.reason} ${BRAND.name} stopped trying, because the next try would be more than ${LATE_LIMIT_MINUTES} minutes after ${limit.since}.`;
    } else if (f.class === 'transient') {
      reason = `${f.reason} ${BRAND.name} tried ${t.attemptCount} times.`;
    }
    // a transient hint says "nothing to do, it tries again", which stops being true here
    const userHint = f.class === 'transient' ? STOPPED_HINT : f.userHint;
    const ok = await this.move({
      targetId: t.id,
      from: 'publishing',
      to: 'failed',
      actor: this.actor,
      claimId,
      releaseClaim: true,
      raw: f.raw,
      // keep 'unknown' when the post may have landed, so a manual retry asks the platform first
      attempt: { attemptId, outcome, raw: f.raw, reason, userHint, retryable: f.class === 'transient' },
      alerts: this.alertsFor(t, attemptId, reason, userHint, f.reconnect, 'publish_failed'),
    });
    if (!ok) await this.store.finishAttempt({ attemptId, outcome, raw: scrubRaw(f.raw), reason, userHint, retryable: false });
    return { status: 'failed' as const };
  }

  /** The claim was superseded while the call ran (lease recovery). Keep the result; never publish again. */
  private async lateResult(t: TargetRecord, attemptId: string, result: Extract<PublishResult, { kind: 'published' | 'processing' }>) {
    await this.store.finishAttempt({ attemptId, outcome: result.kind, raw: scrubRaw(result.raw), retryable: false });
    const current = await this.store.get(t.id);
    if (current?.state === 'needs_attention') {
      const ok = await this.move({
        targetId: t.id,
        from: 'needs_attention',
        to: 'published',
        actor: this.actor,
        note: 'late result from a superseded claim',
        raw: result.raw,
        patch: { externalId: result.externalId, publishedAt: this.clock(), ...(result.kind === 'published' && result.permalink ? { permalink: result.permalink } : {}) },
      });
      if (ok) return { status: 'published' as const };
    }
    if (current?.state === 'skipped') {
      // skipped is final, so the state stays; the owner is told that the post is live after all
      const name = this.adapters.displayName(t.platform);
      const reason = `You skipped this post, but ${name} published it after all: an earlier attempt went through late.`;
      const userHint = `The post is live on ${name}. Remove it there if you do not want it.`;
      await this.store.addAlerts(this.alertsFor(t, `late:${attemptId}`, reason, userHint, false, 'needs_attention'));
    }
    return { status: 'claim_lost' as const };
  }

  /** Fetch the live permalink (AR-2.10). */
  async verify(targetId: string): Promise<{ state: TargetState | null }> {
    const t = await this.store.get(targetId);
    if (!t || (t.state !== 'published' && t.state !== 'processing') || !t.externalId) return { state: t?.state ?? null };
    const adapter = this.adapters.get(t.platform);
    const name = this.adapters.displayName(t.platform);
    const now = this.clock();
    let reconnect = false;
    let res: VerifyResult = adapter
      ? await adapter.verify({ ...this.request(t), externalId: t.externalId }).catch((e: unknown) => {
          ({ reconnect } = classifyThrown(e, name));
          return { kind: 'pending' as const, raw: { code: 'verify_failed', body: e instanceof Error ? e.message : String(e) } };
        })
      : { kind: 'pending', raw: { code: 'no_adapter' } };
    // some platforms are searched by the words of the post: a link that another post of the channel has is not this one's
    if (res.kind === 'live' && (await this.store.heldByOther({ targetId, integrationId: t.integrationId }, { externalId: t.externalId, permalink: res.permalink }))) {
      res = { kind: 'pending', raw: { code: 'belongs_to_other_post' } };
    }

    if (res.kind === 'live') {
      if (t.state === 'processing') {
        await this.move({ targetId, from: 'processing', to: 'published', actor: this.actor, raw: res.raw });
      }
      await this.move({ targetId, from: 'published', to: 'verified', actor: this.actor, raw: res.raw, patch: { permalink: res.permalink, verifiedAt: now } });
      return { state: 'verified' };
    }

    if (res.kind === 'unverifiable') {
      // accepted by the platform, but it offers no official way to read the post back: the owner confirms (AR-2.10)
      const fromState = t.state;
      if (fromState === 'processing') {
        await this.move({ targetId, from: 'processing', to: 'published', actor: this.actor, raw: res.raw });
      }
      await this.move({
        targetId,
        from: 'published',
        to: 'needs_attention',
        actor: this.actor,
        note: 'the platform gives no way to read the post back',
        raw: res.raw,
        ...(res.permalink ? { patch: { permalink: res.permalink } } : {}),
        alerts: this.alertsFor(t, `verify:${t.externalId}`, res.reason, res.userHint, false, 'needs_attention'),
      });
      return { state: 'needs_attention' };
    }

    if (res.kind === 'failed') {
      const f = res.failure;
      const to: TargetState = t.state === 'processing' ? 'failed' : 'needs_attention';
      await this.move({
        targetId,
        from: t.state,
        to,
        actor: this.actor,
        raw: f.raw,
        alerts: this.alertsFor(t, `verify:${now.toISOString()}`, f.reason, f.userHint, f.reconnect, to === 'failed' ? 'publish_failed' : 'needs_attention'),
      });
      return { state: to };
    }

    const since = t.publishedAt ?? t.claimedAt;
    if (since && now.getTime() - since.getTime() > VERIFY_WINDOW_MS) {
      const reason = `${name} accepted the post but ${BRAND.name} could not find it live.`;
      await this.move({
        targetId,
        from: t.state,
        to: 'needs_attention',
        actor: this.actor,
        note: 'no live permalink within the verification window',
        raw: res.raw,
        alerts: this.alertsFor(t, `verify:${t.externalId}`, reason, reconnect ? RECONNECT_HINT(name) : UNCLEAR_HINT(name), reconnect, 'needs_attention'),
      });
      return { state: 'needs_attention' };
    }
    return { state: t.state };
  }

  /** A claim whose lease expired: never re-sent blindly (AR-2.13). */
  private async recoverLease(t: TargetRecord) {
    const attempt = await this.store.lastAttempt(t.id);
    const attemptId = attempt?.claimId === t.claimedBy ? attempt!.id : undefined;

    if (!t.callStartedAt) {
      const reason = 'The worker stopped before sending the post.';
      await this.move({
        targetId: t.id,
        from: 'publishing',
        to: 'scheduled',
        actor: 'reconciler',
        claimId: t.claimedBy ?? undefined,
        requireCallNotStarted: true,
        releaseClaim: true,
        note: 'lease expired before the platform call started',
        raw: { code: 'lease_expired' },
        patch: { retryAt: this.clock() },
        ...(attemptId ? { attempt: { attemptId, outcome: 'transient' as const, raw: { code: 'lease_expired' }, reason, retryable: true } } : {}),
      });
      return;
    }

    const adapter = this.adapters.get(t.platform);
    const found: LookupResult = adapter
      ? await this.lookup(adapter, this.request(t))
      : { kind: 'not_found', certain: false, raw: { code: 'no_adapter' } };

    if (found.kind === 'found') {
      const ok = await this.move({
        targetId: t.id,
        from: 'publishing',
        to: 'published',
        actor: 'reconciler',
        claimId: t.claimedBy ?? undefined,
        releaseClaim: true,
        note: 'lease expired; found on the platform',
        raw: found.raw,
        patch: { externalId: found.externalId, publishedAt: this.clock(), ...(found.permalink ? { permalink: found.permalink } : {}) },
        ...(attemptId ? { attempt: { attemptId, outcome: 'published' as const, raw: found.raw, retryable: false } } : {}),
      });
      if (ok) await this.verify(t.id);
      return;
    }
    // The call started and the post is not there (or nobody can tell): it may still land, so ask the owner.
    await this.unclear(t, t.claimedBy ?? undefined, attemptId, found.raw, 'publishing', found.certain, hintFor(found, this.adapters.displayName(t.platform)), undefined, found.reconnect);
  }

  /** One reconciler run: recover expired leases, verify published posts, list what is due. */
  async reconcile(limit = 100): Promise<ReconcileResult> {
    const now = this.clock();
    const errors: ReconcileResult['errors'] = [];
    const guard = async (targetId: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        errors.push({ targetId, message: e instanceof Error ? e.message : String(e) });
      }
    };

    const stale = await this.store.listExpiredLeases(now, limit);
    for (const t of stale) await guard(t.id, () => this.recoverLease(t));

    const awaiting = await this.store.listAwaitingVerification(limit);
    for (const t of awaiting) await guard(t.id, () => this.verify(t.id));

    const due = await this.store.listDispatchable(this.clock(), limit);
    return {
      dispatch: due.map((t) => ({ id: t.id, organizationId: t.organizationId, platform: t.platform })),
      recovered: stale.length,
      verifiedChecked: awaiting.length,
      errors,
    };
  }

  /** Failure centre: retry now. */
  async retry(organizationId: string, targetId: string, actor: string): Promise<boolean> {
    const t = await this.store.get(targetId, organizationId);
    if (!t || (t.state !== 'failed' && t.state !== 'needs_attention')) return false;
    const now = this.clock();
    return this.move({
      targetId,
      organizationId,
      from: t.state,
      to: 'scheduled',
      actor,
      note: 'retry requested',
      releaseClaim: true,
      patch: { retryAt: now, attemptCount: 0, retryRequestedAt: now },
    });
  }

  /** Failure centre: reschedule to the given slot (AR-2.14). */
  async reschedule(organizationId: string, targetId: string, slot: Schedule, actor: string): Promise<boolean> {
    const t = await this.store.get(targetId, organizationId);
    if (!t || (t.state !== 'failed' && t.state !== 'needs_attention')) return false;
    return this.move({
      targetId,
      organizationId,
      from: t.state,
      to: 'scheduled',
      actor,
      note: `rescheduled to ${slot.localTime} ${slot.timeZone}`,
      releaseClaim: true,
      patch: {
        dueAt: slot.dueAt,
        timeZone: slot.timeZone,
        localTime: slot.localTime,
        retryAt: null,
        retryRequestedAt: null,
        preflightDayAt: null,
        preflightFinalAt: null,
        attemptCount: 0,
      },
    });
  }

  /** Failure centre: the owner gives this post up. It is closed for good and never sent (AR-2.6). */
  async skip(organizationId: string, targetId: string, actor: string): Promise<boolean> {
    const t = await this.store.get(targetId, organizationId);
    if (!t || (t.state !== 'failed' && t.state !== 'needs_attention')) return false;
    return this.move({ targetId, organizationId, from: t.state, to: 'skipped', actor, note: 'skipped by the owner', releaseClaim: true });
  }

  /** Schedule: the owner calls off a post that is still waiting for its time (D-171). Closed for good, like a skip. */
  async cancel(organizationId: string, targetId: string, actor: string): Promise<boolean> {
    // twice: the last check can move it from one waiting state to the other
    // between the read and the write, and it is still waiting then (D-175)
    for (let attempt = 0; attempt < 2; attempt++) {
      const t = await this.store.get(targetId, organizationId);
      if (!t || !CLAIMABLE_STATES.includes(t.state)) return false;
      if (await this.move({ targetId, organizationId, from: t.state, to: 'skipped', actor, note: 'cancelled by the owner', releaseClaim: true })) return true;
    }
    return false;
  }

  /** Failure centre: the owner confirms the post is live (posted by hand or found on the platform). */
  async markDoneManually(organizationId: string, targetId: string, actor: string): Promise<boolean> {
    const t = await this.store.get(targetId, organizationId);
    if (!t || (t.state !== 'needs_attention' && t.state !== 'manual_pending')) return false;
    return this.move({ targetId, organizationId, from: t.state, to: 'done_manually', actor, note: 'owner confirmed the post is live' });
  }
}
