import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository, PrismaTransaction } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { workspaceRuns } from '../account/review-workspace';
import type { AlertInput } from '../alerts/alerts';
import { CLAIMABLE_STATES, FAILURE_STATES, type TargetState } from './states';
import type { AttemptRecord, AttemptResult, CheckedVersion, PublishingStore, TargetRecord, TransitionInput } from './store';

/**
 * Postgres implementation of the publishing store (AR-2.1, AR-2.3). Every
 * state write is an `updateMany` whose `where` holds the expected state (and
 * claim), so concurrent workers are serialised by Postgres row locks and only
 * one of them can win. Prisma only, no raw SQL.
 */

const targetSelect = {
  id: true,
  organizationId: true,
  postId: true,
  integrationId: true,
  occurrenceKey: true,
  idempotencyKey: true,
  state: true,
  timeZone: true,
  localTime: true,
  dueAt: true,
  retryAt: true,
  retryRequestedAt: true,
  leaseExpiresAt: true,
  claimedBy: true,
  claimedAt: true,
  callStartedAt: true,
  attemptCount: true,
  externalId: true,
  permalink: true,
  publishedAt: true,
  verifiedAt: true,
  preflightDayAt: true,
  preflightFinalAt: true,
  approvalStatus: true,
  approvedContentHash: true,
  variant: { select: { enabled: true } },
  // never the token: only the provider identifier (AR-8.7)
  integration: { select: { providerIdentifier: true } },
} satisfies Prisma.PublishTargetSelect;

type TargetRow = Prisma.PublishTargetGetPayload<{ select: typeof targetSelect }>;

function toRecord(row: TargetRow): TargetRecord {
  const { integration, variant, ...rest } = row;
  return { ...rest, state: rest.state as TargetState, platform: integration.providerIdentifier, variantEnabled: variant.enabled };
}

const json = (v: unknown) => (v === undefined || v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue));

const dueWhere = (now: Date): Prisma.PublishTargetWhereInput => ({
  state: { in: [...CLAIMABLE_STATES] },
  OR: [{ retryAt: null, dueAt: { lte: now } }, { retryAt: { lte: now } }],
  // D-194, D-208: nothing of a suspended or shut workspace is found, claimed or sent
  organization: workspaceRuns(process.env, now),
});

@Injectable()
export class PublishingRepository implements PublishingStore {
  constructor(
    private _target: PrismaRepository<'publishTarget'>,
    private _attempt: PrismaRepository<'publishAttempt'>,
    private _alert: PrismaRepository<'postOnceAlert'>,
    private _run: PrismaRepository<'postOnceSchedulerRun'>,
    private _transaction: PrismaTransaction,
  ) {}

  async get(targetId: string, organizationId?: string) {
    const row = await this._target.model.publishTarget.findFirst({
      where: { id: targetId, ...(organizationId ? { organizationId } : {}) },
      select: targetSelect,
    });
    return row ? toRecord(row) : null;
  }

  async listDispatchable(now: Date, limit: number) {
    const rows = await this._target.model.publishTarget.findMany({
      where: dueWhere(now),
      select: targetSelect,
      orderBy: { dueAt: 'asc' },
      take: limit,
    });
    return rows.map(toRecord);
  }

  async listExpiredLeases(now: Date, limit: number) {
    const rows = await this._target.model.publishTarget.findMany({
      where: { state: 'publishing', leaseExpiresAt: { lt: now } },
      select: targetSelect,
      take: limit,
    });
    return rows.map(toRecord);
  }

  async listAwaitingVerification(limit: number) {
    const rows = await this._target.model.publishTarget.findMany({
      where: { state: { in: ['published', 'processing'] } },
      select: targetSelect,
      orderBy: { publishedAt: 'asc' },
      take: limit,
    });
    return rows.map(toRecord);
  }

  async listPreflightDue(now: Date, horizonMs: number, stage: 'day' | 'final', limit: number) {
    const rows = await this._target.model.publishTarget.findMany({
      where: {
        state: { in: [...CLAIMABLE_STATES] },
        dueAt: { lte: new Date(now.getTime() + horizonMs) },
        ...(stage === 'day' ? { preflightDayAt: null } : { preflightFinalAt: null }),
        // D-194, D-208: the check asks the platform with the channel's token
        organization: workspaceRuns(process.env, now),
      },
      select: targetSelect,
      orderBy: { dueAt: 'asc' },
      take: limit,
    });
    return rows.map(toRecord);
  }

  /** Posts of one channel that are still waiting to go out (D-170). */
  listWaiting(organizationId: string, integrationId: string) {
    return this._target.model.publishTarget.findMany({
      where: { organizationId, integrationId, state: { in: [...CLAIMABLE_STATES] } },
      select: { id: true },
    });
  }

  async listUpcomingDueAts(integrationId: string, from: Date) {
    const rows = await this._target.model.publishTarget.findMany({
      where: { integrationId, state: { in: [...CLAIMABLE_STATES] }, dueAt: { gte: from } },
      select: { dueAt: true },
    });
    return rows.map((r) => r.dueAt!).filter(Boolean);
  }

  claim(targetId: string, claimId: string, now: Date, leaseUntil: Date, actor: string) {
    return this._transaction.model.$transaction(async (tx) => {
      const current = await tx.publishTarget.findUnique({ where: { id: targetId }, select: { state: true, organizationId: true } });
      if (!current || !CLAIMABLE_STATES.includes(current.state as TargetState)) return null;
      const won = await tx.publishTarget.updateMany({
        where: { id: targetId, ...dueWhere(now), state: current.state },
        data: {
          state: 'publishing',
          claimedBy: claimId,
          claimedAt: now,
          leaseExpiresAt: leaseUntil,
          callStartedAt: null,
          attemptCount: { increment: 1 },
        },
      });
      if (won.count !== 1) return null;
      const attempt = await tx.publishAttempt.create({
        data: { organizationId: current.organizationId, targetId, claimId, startedAt: now },
        select: { id: true },
      });
      await tx.targetTransition.create({
        data: {
          organizationId: current.organizationId,
          targetId,
          fromState: current.state,
          toState: 'publishing',
          actor,
          note: 'claimed',
          attemptId: attempt.id,
        },
      });
      const row = await tx.publishTarget.findUniqueOrThrow({ where: { id: targetId }, select: targetSelect });
      return { target: toRecord(row), attemptId: attempt.id };
    });
  }

  markCallStarted(targetId: string, claimId: string, attemptId: string, now: Date) {
    return this._transaction.model.$transaction(async (tx) => {
      const won = await tx.publishTarget.updateMany({
        // asked again here, the last step before the platform: a post claimed a moment before the suspension stops too.
        // If this cannot be read the write fails and nothing is sent
        where: { id: targetId, state: 'publishing', claimedBy: claimId, callStartedAt: null, leaseExpiresAt: { gt: now }, organization: workspaceRuns(process.env, now) },
        data: { callStartedAt: now },
      });
      if (won.count !== 1) return false;
      await tx.publishAttempt.update({ where: { id: attemptId }, data: { callStartedAt: now }, select: { id: true } });
      return true;
    });
  }

  private attemptData(r: AttemptResult) {
    return {
      finishedAt: new Date(),
      outcome: r.outcome,
      httpStatus: r.raw?.httpStatus ?? null,
      rawCode: r.raw?.code ?? null,
      rawResponse: json(r.raw),
      reason: r.reason ?? null,
      userHint: r.userHint ?? null,
      retryable: r.retryable ?? false,
    };
  }

  transition(input: TransitionInput) {
    return this._transaction.model.$transaction(async (tx) => {
      const won = await tx.publishTarget.updateMany({
        where: {
          id: input.targetId,
          state: input.from,
          ...(input.organizationId ? { organizationId: input.organizationId } : {}),
          ...(input.claimId !== undefined ? { claimedBy: input.claimId } : {}),
          ...(input.requireCallNotStarted ? { callStartedAt: null } : {}),
          ...(input.checked ? { dueAt: input.checked.dueAt, approvedContentHash: input.checked.approvedContentHash } : {}),
        },
        data: {
          state: input.to,
          ...(input.patch ?? {}),
          // the schedule key holds the original slot; a skipped or moved target frees it (AR-2.3)
          ...(input.to === 'skipped' || input.patch?.dueAt !== undefined ? { scheduleKey: null } : {}),
          ...(input.releaseClaim ? { claimedBy: null, leaseExpiresAt: null, callStartedAt: null } : {}),
        },
      });
      if (won.count !== 1) return false;
      const { organizationId } = await tx.publishTarget.findUniqueOrThrow({ where: { id: input.targetId }, select: { organizationId: true } });
      if (input.attempt) {
        await tx.publishAttempt.updateMany({ where: { id: input.attempt.attemptId, targetId: input.targetId }, data: this.attemptData(input.attempt) });
      }
      await tx.targetTransition.create({
        data: {
          organizationId,
          targetId: input.targetId,
          fromState: input.from,
          toState: input.to,
          actor: input.actor,
          note: input.note ?? null,
          attemptId: input.attempt?.attemptId ?? null,
          rawResponse: json(input.raw),
        },
      });
      if (input.alerts?.length) {
        await tx.postOnceAlert.createMany({ data: input.alerts.map(alertRow), skipDuplicates: true });
      }
      return true;
    });
  }

  async finishAttempt(r: AttemptResult) {
    await this._attempt.model.publishAttempt.updateMany({ where: { id: r.attemptId }, data: this.attemptData(r) });
  }

  async lastAttempt(targetId: string): Promise<AttemptRecord | null> {
    const a = await this._attempt.model.publishAttempt.findFirst({
      where: { targetId },
      orderBy: { startedAt: 'desc' },
      select: { id: true, targetId: true, claimId: true, startedAt: true, callStartedAt: true, finishedAt: true, outcome: true },
    });
    return a ? { ...a, outcome: a.outcome as AttemptRecord['outcome'] } : null;
  }

  async lastPlatformAttempt(targetId: string): Promise<AttemptRecord | null> {
    const a = await this._attempt.model.publishAttempt.findFirst({
      where: { targetId, callStartedAt: { not: null } },
      orderBy: { startedAt: 'desc' },
      select: { id: true, targetId: true, claimId: true, startedAt: true, callStartedAt: true, finishedAt: true, outcome: true },
    });
    return a ? { ...a, outcome: a.outcome as AttemptRecord['outcome'] } : null;
  }

  async heldByOther({ targetId, integrationId }: { targetId: string; integrationId: string }, { externalId, permalink }: { externalId: string; permalink?: string }) {
    const other = await this._target.model.publishTarget.findFirst({
      where: { integrationId, id: { not: targetId }, OR: [{ externalId }, ...(permalink ? [{ permalink }] : [])] },
      select: { id: true },
    });
    return !!other;
  }

  async addAlerts(alerts: AlertInput[]) {
    if (!alerts.length) return;
    await this._alert.model.postOnceAlert.createMany({ data: alerts.map(alertRow), skipDuplicates: true });
  }

  markPreflight({ id, dueAt, approvedContentHash }: CheckedVersion & { id: string }, stage: 'day' | 'final', at: Date, alerts: AlertInput[] = []) {
    return this._transaction.model.$transaction(async (tx) => {
      const won = await tx.publishTarget.updateMany({
        where: { id, dueAt, approvedContentHash },
        data: stage === 'day' ? { preflightDayAt: at } : { preflightFinalAt: at },
      });
      if (won.count !== 1) return false;
      if (alerts.length) await tx.postOnceAlert.createMany({ data: alerts.map(alertRow), skipDuplicates: true });
      return true;
    });
  }

  /** Failure centre list (AR-0.1: scoped by organization). No credentials are selected. */
  listFailures(organizationId: string) {
    return this._target.model.publishTarget.findMany({
      where: { organizationId, state: { in: [...FAILURE_STATES] } },
      orderBy: { updatedAt: 'desc' },
      take: 200,
      select: {
        id: true,
        state: true,
        dueAt: true,
        timeZone: true,
        localTime: true,
        updatedAt: true,
        integrationId: true,
        integration: { select: { name: true, picture: true, providerIdentifier: true, refreshNeeded: true } },
        variant: { select: { fields: true, composedPost: { select: { masterCaption: true } } } },
        attempts: {
          orderBy: { startedAt: 'desc' },
          take: 1,
          select: { reason: true, userHint: true, httpStatus: true, outcome: true, finishedAt: true },
        },
      },
    });
  }

  /**
   * D-080: true when a PostOnce target publishes this upstream post row. Upstream's own post
   * workflows then treat the row as absent, so only PostOnce ever sends it (AR-2.3).
   */
  async ownsUpstreamPost(postId: string) {
    return (await this._target.model.publishTarget.count({ where: { postId } })) > 0;
  }

  /** What a target publishes: the upstream post row as stored now (AR-5.3), scoped by organization. No credentials. */
  publishSource(organizationId: string, targetId: string) {
    return this._target.model.publishTarget.findFirst({
      where: { id: targetId, organizationId },
      select: {
        createdAt: true,
        post: { select: { id: true, content: true, image: true, settings: true, deletedAt: true } },
      },
    });
  }

  /** Posting times and time zone needed to find the next open slot; no credentials. */
  slotFacts(organizationId: string, targetId: string) {
    return this._target.model.publishTarget.findFirst({
      where: { id: targetId, organizationId },
      select: { integrationId: true, timeZone: true, integration: { select: { postingTimes: true } } },
    });
  }

  /** Reconciler heartbeat (AR-2.2). Only a completed run moves lastRunAt, so a run that keeps crashing still goes stale. */
  async recordRun(name: string, at: Date, ok: boolean, error?: string) {
    const data = ok ? { lastRunAt: at, lastOk: true, lastError: error ?? null, staleAlertedAt: null } : { lastOk: false, lastError: error ?? null };
    await this._run.model.postOnceSchedulerRun.upsert({ where: { name }, create: { name, ...data }, update: data });
  }

  getRun(name: string) {
    return this._run.model.postOnceSchedulerRun.findUnique({ where: { name } });
  }

  /** Marks the current stale episode as alerted. Returns false if it already was (one alert per episode). */
  async markStaleAlerted(name: string, at: Date) {
    await this._run.model.postOnceSchedulerRun.upsert({ where: { name }, create: { name }, update: {} });
    const r = await this._run.model.postOnceSchedulerRun.updateMany({ where: { name, staleAlertedAt: null }, data: { staleAlertedAt: at } });
    return r.count === 1;
  }

  /** Organizations with posts still waiting to go out: they are the ones a stopped scheduler affects. */
  async organizationsWithPendingTargets() {
    const rows = await this._target.model.publishTarget.findMany({
      where: { state: { in: [...CLAIMABLE_STATES, 'publishing'] } },
      distinct: ['organizationId'],
      select: { organizationId: true },
    });
    return rows.map((r) => r.organizationId);
  }
}

export function alertRow(a: AlertInput): Prisma.PostOnceAlertCreateManyInput {
  return {
    organizationId: a.organizationId,
    kind: a.kind,
    channel: a.channel,
    targetId: a.targetId ?? null,
    integrationId: a.integrationId ?? null,
    dedupeKey: a.dedupeKey,
    payload: a.payload as unknown as Prisma.InputJsonValue,
  };
}
