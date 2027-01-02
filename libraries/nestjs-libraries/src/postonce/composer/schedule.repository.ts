import { createHash, randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository, PrismaTransaction } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { CLAIMABLE_STATES, ON_ITS_WAY, WENT_OUT, type TargetState } from '../publishing/states';
import { MAY_BE_LIVE } from '../publishing/store';
import type { Schedule } from '../publishing/wall-clock';
import type { PlannedVariant, ScheduleChannel } from './schedule.plan';
import { removeDraft } from './draft.repository';

/**
 * The double-post key of a scheduled target (AR-2.3): channel, due instant and approved content.
 * Unique in Postgres, so two Schedule requests that both pass the read below cannot both write.
 */
export const scheduleKey = (integrationId: string, dueAt: Date, contentHash: string) =>
  createHash('sha256').update(`${integrationId}|${dueAt.toISOString()}|${contentHash}`).digest('hex');

/** A post nobody has begun to send: it waits, and no try was ever made, so no answer of a platform can still come in (D-226). */
const UNTOUCHED = { state: { in: [...CLAIMABLE_STATES] }, claimedBy: null, attemptCount: 0, attempts: { none: {} } } satisfies Prisma.PublishTargetWhereInput;

/** The unique schedule key: a racing request wrote the same post first, and this transaction rolled back. */
const isTwin = (e: unknown) => {
  const err = e as { code?: string; meta?: { target?: unknown } };
  return err.code === 'P2002' && String(err.meta?.target ?? '').includes('scheduleKey');
};

/** What a version stores, for a new post and for a changed one. */
const variantData = (v: PlannedVariant) => ({
  format: v.format,
  fields: { caption: v.caption, mediaIds: v.mediaIds, choices: v.choices } as unknown as Prisma.InputJsonValue,
  profileVersion: v.profileVersion,
  locked: v.locked,
  // `ok` is what the pre-publish check reads (D-160)
  validation: { ok: !v.issues.some((i) => i.severity === 'block'), issues: v.issues, changes: v.changes, confirmed: v.confirmed } as unknown as Prisma.InputJsonValue,
  costEstimateUsd: v.costUsd,
});

/** States whose platform call has happened or still may (manual and cancelled posts cost nothing). */
const BILLABLE: TargetState[] = ['scheduled', 'preflight_passed', 'publishing', 'processing', 'published', 'verified', 'needs_attention'];

/**
 * Writes a scheduled post: the composed post, one variant per channel, the
 * upstream post row each target publishes, and the publish targets, in one
 * transaction (AR-2.1). Every read and write is scoped by organization
 * (AR-0.1); no credential column is read.
 */
@Injectable()
export class ScheduleRepository {
  constructor(
    private _integration: PrismaRepository<'integration'>,
    private _target: PrismaRepository<'publishTarget'>,
    private _transaction: PrismaTransaction,
  ) {}

  /** The organization's social channels, or only those with these IDs. */
  async channels(organizationId: string, ids?: string[]): Promise<(ScheduleChannel & { picture: string | null })[]> {
    const rows = await this._integration.model.integration.findMany({
      where: { organizationId, deletedAt: null, type: 'social', ...(ids ? { id: { in: ids } } : {}) },
      orderBy: { name: 'asc' },
      select: { id: true, providerIdentifier: true, name: true, picture: true, disabled: true, refreshNeeded: true, inBetweenSteps: true },
    });
    return rows.map((r) => ({
      id: r.id,
      platform: r.providerIdentifier,
      name: r.name,
      picture: r.picture,
      disabled: r.disabled,
      refreshNeeded: r.refreshNeeded,
      inBetweenSteps: r.inBetweenSteps,
    }));
  }

  /**
   * Creates everything for one approved post and returns the target IDs, or null when the same
   * text is already scheduled on one of these channels at that time (a double click or a client
   * retry must not post twice, AR-2.3). The read catches the usual case; the unique schedule key
   * catches two requests that read at the same moment. A draft it was written in goes away with it,
   * so one draft is scheduled once: 'draft_gone' when it was saved again, scheduled or deleted since it was read (D-226).
   */
  async create(organizationId: string, userId: string, schedule: Schedule, variants: PlannedVariant[], masterCaption?: string, draftId?: string, draftSeen?: Date) {
    try {
      return await this.write(organizationId, userId, schedule, variants, masterCaption, draftId, draftSeen);
    } catch (e) {
      if (isTwin(e)) return null;
      throw e;
    }
  }

  /**
   * Changes a post that still waits, in place: its text, files, choices and time (D-226). The row that sends it
   * is written first and only while nobody has begun to send it, so the change and the claim of the worker
   * cannot both win, and there is never a second row that could be sent.
   */
  async change(organizationId: string, userId: string, targetId: string, schedule: Schedule, v: PlannedVariant): Promise<'changed' | 'twin' | 'gone'> {
    try {
      return await this._transaction.model.$transaction(async (tx) => {
        const where = { id: targetId, organizationId, integrationId: v.integrationId, post: { deletedAt: null }, ...UNTOUCHED };
        const current = await tx.publishTarget.findFirst({ where, select: { state: true, variantId: true, postId: true } });
        if (!current) return 'gone';
        const twin = await tx.publishTarget.findFirst({
          where: {
            organizationId,
            id: { not: targetId },
            dueAt: schedule.dueAt,
            state: { notIn: ['skipped'] },
            integrationId: v.integrationId,
            approvedContentHash: v.contentHash,
          },
          select: { id: true },
        });
        if (twin) return 'twin';
        const won = await tx.publishTarget.updateMany({
          where,
          data: {
            // the checks before a post run again for what it is now
            state: 'scheduled',
            preflightDayAt: null,
            preflightFinalAt: null,
            scheduleKey: scheduleKey(v.integrationId, schedule.dueAt, v.contentHash),
            timeZone: schedule.timeZone,
            localTime: schedule.localTime,
            dueAt: schedule.dueAt,
            retryAt: null,
            approvalStatus: 'approved',
            approvedContentHash: v.contentHash,
          },
        });
        if (won.count !== 1) return 'gone';
        await tx.postVariant.update({ where: { id: current.variantId }, data: variantData(v), select: { id: true } });
        await tx.post.update({
          where: { id: current.postId },
          data: { publishDate: schedule.dueAt, content: v.caption, image: v.image, settings: v.settings },
          select: { id: true },
        });
        await tx.targetTransition.create({
          data: {
            organizationId,
            targetId,
            fromState: current.state,
            toState: 'scheduled',
            actor: `user:${userId}`,
            note: v.confirmed.length ? `Changed and approved, including ${v.confirmed.join(', ')}` : 'Changed and approved',
          },
        });
        return 'changed';
      });
    } catch (e) {
      if (isTwin(e)) return 'twin';
      throw e;
    }
  }

  /** A post that can still be changed, with everything needed to open it again. No credentials. */
  changeable(organizationId: string, id: string) {
    return this._target.model.publishTarget.findFirst({
      where: { id, organizationId, post: { deletedAt: null }, ...UNTOUCHED },
      select: {
        integrationId: true,
        timeZone: true,
        localTime: true,
        variant: { select: { fields: true, locked: true } },
        post: { select: { content: true, image: true, settings: true } },
      },
    });
  }

  private write(organizationId: string, userId: string, schedule: Schedule, variants: PlannedVariant[], masterCaption?: string, draftId?: string, draftSeen?: Date) {
    return this._transaction.model.$transaction(async (tx) => {
      const twin = await tx.publishTarget.findFirst({
        where: {
          organizationId,
          dueAt: schedule.dueAt,
          state: { notIn: ['skipped'] },
          OR: variants.map((v) => ({ integrationId: v.integrationId, approvedContentHash: v.contentHash })),
        },
        select: { id: true },
      });
      if (twin) return null;
      if (draftId && !(await removeDraft(tx, organizationId, draftId, draftSeen))) return 'draft_gone' as const;
      const composed = await tx.composedPost.create({
        data: {
          organizationId,
          createdById: userId,
          masterCaption: masterCaption?.trim() ? masterCaption : variants[0].caption,
          timeZone: schedule.timeZone,
          localTime: schedule.localTime,
          scheduledAt: schedule.dueAt,
        },
        select: { id: true },
      });
      const targets: { id: string; integrationId: string }[] = [];
      for (const v of variants) {
        const variant = await tx.postVariant.create({
          data: {
            organizationId,
            composedPostId: composed.id,
            integrationId: v.integrationId,
            ...variantData(v),
          },
          select: { id: true },
        });
        // DRAFT: upstream only publishes QUEUE posts, so this row is never sent twice (D-075)
        const post = await tx.post.create({
          data: {
            organizationId,
            integrationId: v.integrationId,
            // its own: the calendar opens, copies and deletes a whole group (D-175)
            group: randomUUID(),
            publishDate: schedule.dueAt,
            state: 'DRAFT',
            content: v.caption,
            image: v.image,
            settings: v.settings,
            creationMethod: 'WEB',
          },
          select: { id: true },
        });
        const target = await tx.publishTarget.create({
          data: {
            organizationId,
            variantId: variant.id,
            postId: post.id,
            integrationId: v.integrationId,
            idempotencyKey: `po_${randomUUID()}`,
            scheduleKey: scheduleKey(v.integrationId, schedule.dueAt, v.contentHash),
            state: 'scheduled',
            timeZone: schedule.timeZone,
            localTime: schedule.localTime,
            dueAt: schedule.dueAt,
            approvalStatus: 'approved',
            approvedContentHash: v.contentHash,
          },
          select: { id: true },
        });
        await tx.targetTransition.create({
          data: {
            organizationId,
            targetId: target.id,
            fromState: null,
            toState: 'scheduled',
            actor: `user:${userId}`,
            note: v.confirmed.length ? `Approved, including ${v.confirmed.join(', ')}` : 'Approved',
          },
        });
        targets.push({ id: target.id, integrationId: v.integrationId });
      }
      return { composedPostId: composed.id, targets };
    });
  }

  /**
   * The organization's posts, newest due first, with state and permalink: every one that still waits, so it
   * can be cancelled and the calendar names it, and the latest 100 of the others (D-175).
   */
  async list(organizationId: string) {
    const waiting = [...CLAIMABLE_STATES];
    const [open, others] = await Promise.all([this.rows(organizationId, { in: waiting }), this.rows(organizationId, { notIn: waiting }, 100)]);
    return [...open, ...others].sort((a, b) => (b.dueAt?.getTime() ?? Infinity) - (a.dueAt?.getTime() ?? Infinity));
  }

  /** One post of the organization, with what a question about it at the platform needs. */
  externalPost(organizationId: string, id: string) {
    return this._target.model.publishTarget.findFirst({
      where: { id, organizationId, variant: { deletedAt: null } },
      select: {
        id: true,
        postId: true,
        integrationId: true,
        idempotencyKey: true,
        approvedContentHash: true,
        externalId: true,
        integration: { select: { providerIdentifier: true } },
      },
    });
  }

  /** What this workspace sent or is about to send, newest first: to see where a post already went (D-228). */
  sent(organizationId: string, take: number) {
    return this._target.model.publishTarget.findMany({
      where: { organizationId, state: { in: [...CLAIMABLE_STATES, ...ON_ITS_WAY, ...WENT_OUT] }, variant: { deletedAt: null } },
      orderBy: { dueAt: 'desc' },
      take,
      select: { integrationId: true, state: true, externalId: true, permalink: true, variant: { select: { composedPostId: true, fields: true } } },
    });
  }

  private rows(organizationId: string, state: Prisma.EnumPublishTargetStateFilter, take?: number) {
    return this._target.model.publishTarget.findMany({
      where: { organizationId, state, variant: { deletedAt: null } },
      orderBy: { dueAt: 'desc' },
      take,
      select: {
        id: true,
        postId: true,
        state: true,
        dueAt: true,
        retryAt: true,
        attemptCount: true,
        timeZone: true,
        localTime: true,
        permalink: true,
        verifiedAt: true,
        integration: { select: { name: true, picture: true, providerIdentifier: true } },
        variant: { select: { fields: true, costEstimateUsd: true } },
        post: { select: { settings: true } },
        claimedBy: true,
        attempts: { orderBy: { startedAt: 'desc' }, take: 1, select: { reason: true, userHint: true } },
        externalId: true,
        _count: { select: { attempts: { where: { outcome: { in: [...MAY_BE_LIVE] } } } } },
      },
    });
  }

  /** Estimated platform spend for posts due in [from, to), per platform. */
  async cost(organizationId: string, from: Date, to: Date) {
    const rows = await this._target.model.publishTarget.findMany({
      where: { organizationId, dueAt: { gte: from, lt: to }, state: { in: BILLABLE }, variant: { costEstimateUsd: { gt: 0 } } },
      select: { integration: { select: { providerIdentifier: true } }, variant: { select: { costEstimateUsd: true } } },
    });
    const byPlatform: Record<string, number> = {};
    for (const r of rows) {
      const p = r.integration.providerIdentifier;
      byPlatform[p] = (byPlatform[p] ?? 0) + Number(r.variant.costEstimateUsd ?? 0);
    }
    return byPlatform;
  }
}
