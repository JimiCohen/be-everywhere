/**
 * TEST DOUBLE. In-memory PublishingStore with the same conditional-write rules
 * as the Prisma repository, checked by the same contract suite
 * (store.contract.ts). Never imported by production code (enforced by
 * publishing/no-test-doubles.test.ts).
 */
import type { AlertInput } from '../../alerts/alerts';
import type { RawResponse } from '../errors';
import { CLAIMABLE_STATES, type TargetState } from '../states';
import type {
  AttemptRecord,
  AttemptResult,
  CheckedVersion,
  PublishingStore,
  TargetRecord,
  TransitionInput,
} from '../store';

export interface StoredAttempt extends AttemptRecord {
  httpStatus: number | null;
  rawCode: string | null;
  rawResponse: unknown;
  reason: string | null;
  userHint: string | null;
  retryable: boolean;
}

export interface StoredTransition {
  targetId: string;
  fromState: TargetState | null;
  toState: TargetState;
  actor: string;
  note: string | null;
  attemptId: string | null;
  rawResponse: RawResponse | null;
  at: Date;
}

let seq = 0;
const id = (p: string) => `${p}_${++seq}`;

export function newTarget(partial: Partial<TargetRecord> & Pick<TargetRecord, 'id'>): TargetRecord {
  return {
    organizationId: 'org_1',
    postId: `post_${partial.id}`,
    integrationId: `int_${partial.id}`,
    platform: 'bluesky',
    occurrenceKey: 'once',
    idempotencyKey: `idem_${partial.id}`,
    state: 'scheduled',
    timeZone: 'Europe/London',
    localTime: null,
    dueAt: new Date('2027-01-15T09:00:00Z'),
    retryAt: null,
    retryRequestedAt: null,
    leaseExpiresAt: null,
    claimedBy: null,
    claimedAt: null,
    callStartedAt: null,
    attemptCount: 0,
    externalId: null,
    permalink: null,
    publishedAt: null,
    verifiedAt: null,
    preflightDayAt: null,
    preflightFinalAt: null,
    approvalStatus: null,
    approvedContentHash: null,
    variantEnabled: true,
    ...partial,
  };
}

export class MemoryPublishingStore implements PublishingStore {
  readonly targets = new Map<string, TargetRecord>();
  readonly attempts: StoredAttempt[] = [];
  readonly transitions: StoredTransition[] = [];
  readonly alerts: (AlertInput & { createdAt: Date })[] = [];
  /** chaos hook: throw instead of writing this transition (simulates a crash after the platform call) */
  crashOnTransitionTo: TargetState | null = null;
  /** chaos hook: throw instead of marking the call started (simulates a crash before the platform call) */
  crashOnMarkCallStarted = false;

  add(...targets: TargetRecord[]) {
    for (const t of targets) {
      const key = `${t.postId}|${t.integrationId}|${t.occurrenceKey}`;
      for (const o of this.targets.values()) {
        if (`${o.postId}|${o.integrationId}|${o.occurrenceKey}` === key) throw new Error('Unique constraint (postId, integrationId, occurrenceKey)');
        if (o.idempotencyKey === t.idempotencyKey) throw new Error('Unique constraint idempotencyKey');
      }
      this.targets.set(t.id, { ...t });
    }
  }

  private copy(t: TargetRecord | undefined) {
    return t ? { ...t } : null;
  }

  private due(t: TargetRecord, now: Date) {
    const at = t.retryAt ?? t.dueAt;
    return CLAIMABLE_STATES.includes(t.state) && !!at && at.getTime() <= now.getTime();
  }

  async get(targetId: string, organizationId?: string) {
    const t = this.targets.get(targetId);
    if (!t || (organizationId && t.organizationId !== organizationId)) return null;
    return this.copy(t);
  }

  async listDispatchable(now: Date, limit: number) {
    return [...this.targets.values()].filter((t) => this.due(t, now)).slice(0, limit).map((t) => ({ ...t }));
  }

  async listExpiredLeases(now: Date, limit: number) {
    return [...this.targets.values()]
      .filter((t) => t.state === 'publishing' && !!t.leaseExpiresAt && t.leaseExpiresAt.getTime() < now.getTime())
      .slice(0, limit)
      .map((t) => ({ ...t }));
  }

  async listAwaitingVerification(limit: number) {
    return [...this.targets.values()].filter((t) => t.state === 'published' || t.state === 'processing').slice(0, limit).map((t) => ({ ...t }));
  }

  async listPreflightDue(now: Date, horizonMs: number, stage: 'day' | 'final', limit: number) {
    const field = stage === 'day' ? 'preflightDayAt' : 'preflightFinalAt';
    return [...this.targets.values()]
      .filter(
        (t) =>
          CLAIMABLE_STATES.includes(t.state) &&
          !!t.dueAt &&
          t.dueAt.getTime() - now.getTime() <= horizonMs &&
          t[field] === null,
      )
      .slice(0, limit)
      .map((t) => ({ ...t }));
  }

  async listUpcomingDueAts(integrationId: string, from: Date) {
    return [...this.targets.values()]
      .filter((t) => t.integrationId === integrationId && CLAIMABLE_STATES.includes(t.state) && !!t.dueAt && t.dueAt >= from)
      .map((t) => t.dueAt!);
  }

  async claim(targetId: string, claimId: string, now: Date, leaseUntil: Date, actor: string) {
    const t = this.targets.get(targetId);
    if (!t || !this.due(t, now)) return null;
    const from = t.state;
    Object.assign(t, {
      state: 'publishing' as const,
      claimedBy: claimId,
      claimedAt: now,
      leaseExpiresAt: leaseUntil,
      callStartedAt: null,
      attemptCount: t.attemptCount + 1,
    });
    const attemptId = id('att');
    this.attempts.push({
      id: attemptId,
      targetId,
      claimId,
      startedAt: now,
      callStartedAt: null,
      finishedAt: null,
      outcome: null,
      httpStatus: null,
      rawCode: null,
      rawResponse: null,
      reason: null,
      userHint: null,
      retryable: false,
    });
    this.transitions.push({ targetId, fromState: from, toState: 'publishing', actor, note: 'claimed', attemptId, rawResponse: null, at: now });
    return { target: { ...t }, attemptId };
  }

  async markCallStarted(targetId: string, claimId: string, attemptId: string, now: Date) {
    if (this.crashOnMarkCallStarted) throw new Error('simulated worker crash before the platform call');
    const t = this.targets.get(targetId);
    if (!t || t.state !== 'publishing' || t.claimedBy !== claimId || t.callStartedAt) return false;
    if (!t.leaseExpiresAt || t.leaseExpiresAt.getTime() <= now.getTime()) return false;
    t.callStartedAt = now;
    const a = this.attempts.find((x) => x.id === attemptId);
    if (a) a.callStartedAt = now;
    return true;
  }

  async transition(input: TransitionInput) {
    if (this.crashOnTransitionTo === input.to) throw new Error(`simulated worker crash before saving ${input.to}`);
    const t = this.targets.get(input.targetId);
    if (!t || t.state !== input.from) return false;
    if (input.organizationId && t.organizationId !== input.organizationId) return false;
    if (input.claimId !== undefined && t.claimedBy !== input.claimId) return false;
    if (input.requireCallNotStarted && t.callStartedAt) return false;
    if (input.checked && !this.isVersion(t, input.checked)) return false;
    Object.assign(t, { state: input.to }, input.patch ?? {});
    if (input.releaseClaim) Object.assign(t, { claimedBy: null, leaseExpiresAt: null, callStartedAt: null });
    if (input.attempt) this.applyAttempt(input.attempt);
    this.transitions.push({
      targetId: t.id,
      fromState: input.from,
      toState: input.to,
      actor: input.actor,
      note: input.note ?? null,
      attemptId: input.attempt?.attemptId ?? null,
      rawResponse: input.raw ?? null,
      at: new Date(),
    });
    if (input.alerts) await this.addAlerts(input.alerts);
    return true;
  }

  private applyAttempt(r: AttemptResult) {
    const a = this.attempts.find((x) => x.id === r.attemptId);
    if (!a) return;
    Object.assign(a, {
      finishedAt: new Date(),
      outcome: r.outcome,
      httpStatus: r.raw?.httpStatus ?? null,
      rawCode: r.raw?.code ?? null,
      rawResponse: r.raw ?? null,
      reason: r.reason ?? null,
      userHint: r.userHint ?? null,
      retryable: r.retryable ?? false,
    });
  }

  async finishAttempt(r: AttemptResult) {
    this.applyAttempt(r);
  }

  async lastAttempt(targetId: string) {
    const list = this.attempts.filter((a) => a.targetId === targetId);
    return list.length ? { ...list[list.length - 1] } : null;
  }

  async lastPlatformAttempt(targetId: string) {
    const list = this.attempts.filter((a) => a.targetId === targetId && a.callStartedAt);
    return list.length ? { ...list[list.length - 1] } : null;
  }

  async heldByOther({ targetId, integrationId }: { targetId: string; integrationId: string }, { externalId, permalink }: { externalId: string; permalink?: string }) {
    return [...this.targets.values()].some((t) => t.id !== targetId && t.integrationId === integrationId && (t.externalId === externalId || (!!permalink && t.permalink === permalink)));
  }

  async addAlerts(alerts: AlertInput[]) {
    for (const a of alerts) {
      if (this.alerts.some((x) => x.dedupeKey === a.dedupeKey)) continue;
      this.alerts.push({ ...a, createdAt: new Date() });
    }
  }

  async markPreflight(target: CheckedVersion & { id: string }, stage: 'day' | 'final', at: Date, alerts: AlertInput[] = []) {
    const t = this.targets.get(target.id);
    if (!t || !this.isVersion(t, target)) return false;
    t[stage === 'day' ? 'preflightDayAt' : 'preflightFinalAt'] = at;
    await this.addAlerts(alerts);
    return true;
  }

  private isVersion(t: TargetRecord, checked: CheckedVersion) {
    return t.dueAt?.getTime() === checked.dueAt?.getTime() && t.approvedContentHash === checked.approvedContentHash;
  }
}
