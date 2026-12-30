import { createHash, randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository, PrismaTransaction } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { CLAIMABLE_STATES, type TargetState } from '../publishing/states';
import { MAY_BE_LIVE } from '../publishing/store';
import type { Schedule } from '../publishing/wall-clock';
import type { PlannedVariant, ScheduleChannel } from './schedule.plan';

/**
 * The double-post key of a scheduled target (AR-2.3): channel, due instant and approved content.
 * Unique in Postgres, so two Schedule requests that both pass the read below cannot both write.
 */
export const scheduleKey = (integrationId: string, dueAt: Date, contentHash: string) =>
  createHash('sha256').update(`${integrationId}|${dueAt.toISOString()}|${contentHash}`).digest('hex');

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
   * catches two requests that read at the same moment.
   */
  async create(organizationId: string, userId: string, schedule: Schedule, variants: PlannedVariant[], masterCaption?: string) {
    try {
      return await this.write(organizationId, userId, schedule, variants, masterCaption);
    } catch (e) {
      // the unique schedule key: a racing request wrote the same post first, and this transaction rolled back
      const err = e as { code?: string; meta?: { target?: unknown } };
      if (err.code === 'P2002' && String(err.meta?.target ?? '').includes('scheduleKey')) return null;
      throw e;
    }
  }

  private write(organizationId: string, userId: string, schedule: Schedule, variants: PlannedVariant[], masterCaption?: string) {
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
            format: v.format,
            fields: { caption: v.caption },
            profileVersion: v.profileVersion,
            locked: v.locked,
            // `ok` is what the pre-publish check reads (D-160)
            validation: { ok: !v.issues.some((i) => i.severity === 'block'), issues: v.issues, changes: v.changes, confirmed: v.confirmed } as unknown as Prisma.InputJsonValue,
            costEstimateUsd: v.costUsd,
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
