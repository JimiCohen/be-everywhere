import { Injectable } from '@nestjs/common';
import { PrismaRepository, PrismaTransaction } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { assertTransition, CLAIMABLE_STATES, TargetState } from '@gitroom/nestjs-libraries/postonce/publishing/states';
import { HELD_HINT, HELD_NOTE, HELD_REASON } from '@gitroom/nestjs-libraries/postonce/account/suspension';
import { reviewClosed } from '@gitroom/nestjs-libraries/postonce/account/review-workspace';

/** Reads and writes for suspending a workspace (D-194). Names, dates and counts only; no credential column is read. */
@Injectable()
export class SuspensionRepository {
  constructor(
    private _organization: PrismaRepository<'organization'>,
    private _target: PrismaRepository<'publishTarget'>,
    private _post: PrismaRepository<'post'>,
    private _transaction: PrismaTransaction,
  ) {}

  /** Throws when it cannot be read, and a missing workspace counts as suspended, like a review workspace that is shut (D-208): whoever asks must then not act. */
  async isSuspended(organizationId: string): Promise<boolean> {
    const row = await this._organization.model.organization.findUnique({ where: { id: organizationId }, select: { suspendedAt: true } });
    return !row || !!row.suspendedAt || reviewClosed([{ id: organizationId }], process.env);
  }

  /** True for a post of a suspended workspace, or of a review workspace that is shut. A post that is not there is left to whoever asked. */
  async postIsOfSuspended(postId: string): Promise<boolean> {
    const row = await this._post.model.post.findUnique({ where: { id: postId }, select: { organization: { select: { id: true, suspendedAt: true } } } });
    return !!row?.organization && (!!row.organization.suspendedAt || reviewClosed([row.organization], process.env));
  }

  async find(organizationId: string) {
    const row = await this._organization.model.organization.findUnique({
      where: { id: organizationId },
      select: { name: true, suspendedAt: true, _count: { select: { users: true } } },
    });
    if (!row) return null;
    const [waitingTargets, waitingPosts] = await Promise.all([
      this._target.model.publishTarget.count({ where: { organizationId, state: { in: [...CLAIMABLE_STATES] } } }),
      this._post.model.post.count({ where: { organizationId, state: 'QUEUE', deletedAt: null } }),
    ]);
    return { name: row.name, suspendedAt: row.suspendedAt, members: row._count.users, waitingTargets, waitingPosts };
  }

  set(organizationId: string, at: Date | null, reason: string | null) {
    return this._organization.model.organization.update({
      where: { id: organizationId },
      data: { suspendedAt: at, suspendedReason: reason },
      select: { id: true },
    });
  }

  /**
   * Every post still waiting is taken out of the queue for good: Schedule's posts go to "needs attention"
   * with a note, the calendar's go back to drafts. Neither is sent again unless the owner schedules it again,
   * so a post whose time passed while the workspace was suspended never goes out late.
   */
  holdWaiting(organizationId: string, actor: string) {
    return this._transaction.model.$transaction(async (tx) => {
      const waiting = await tx.publishTarget.findMany({
        where: { organizationId, state: { in: [...CLAIMABLE_STATES] } },
        select: { id: true, state: true },
      });
      let heldTargets = 0;
      const now = new Date();
      for (const { id, state } of waiting) {
        assertTransition(state as TargetState, 'needs_attention');
        const moved = await tx.publishTarget.updateMany({
          where: { id, state },
          data: { state: 'needs_attention', claimedBy: null, claimedAt: null, leaseExpiresAt: null, retryAt: null },
        });
        if (moved.count !== 1) continue;
        heldTargets++;
        // what the Failures screen shows the owner for this post
        await tx.publishAttempt.create({
          data: { organizationId, targetId: id, startedAt: now, finishedAt: now, outcome: 'refused', rawCode: 'workspace_suspended', reason: HELD_REASON, userHint: HELD_HINT, retryable: false },
        });
        await tx.targetTransition.create({
          data: { organizationId, targetId: id, fromState: state, toState: 'needs_attention', actor, note: HELD_NOTE },
        });
      }
      const posts = await tx.post.updateMany({ where: { organizationId, state: 'QUEUE', deletedAt: null }, data: { state: 'DRAFT' } });
      // alerts that were waiting are not sent later, when the suspension is lifted
      await tx.postOnceAlert.updateMany({ where: { organizationId, sentAt: null, skippedReason: null }, data: { skippedReason: 'workspace suspended' } });
      return { heldTargets, heldPosts: posts.count };
    }, { timeout: 60000 });
  }
}
