import { Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { createHash } from 'crypto';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { CLAIMABLE_STATES } from '../publishing/states';

/**
 * Erases what a deleted account left behind (D-168). Upstream only marks the
 * workspace and its posts as deleted. The privacy page describes what goes
 * and what stays: a table that is added here or left out changes that page,
 * and a test stops a new table that is in neither list.
 */
@Injectable()
export class AccountEraseRepository {
  constructor(
    private _transaction: PrismaTransaction,
    private _user: PrismaRepository<'user'>,
    private _userOrg: PrismaRepository<'userOrganization'>,
    private _integration: PrismaRepository<'integration'>,
    private _post: PrismaRepository<'post'>,
    private _target: PrismaRepository<'publishTarget'>,
  ) {}

  /** Nothing goes out any more from here on. The rows themselves go last. */
  closeWaitingTargets(organizationId: string) {
    return this._target.model.publishTarget.updateMany({
      where: { organizationId, state: { in: [...CLAIMABLE_STATES] } },
      data: { state: 'skipped' },
    });
  }

  getChannels(organizationId: string) {
    return this._integration.model.integration.findMany({
      where: { organizationId },
      select: { id: true, deletedAt: true },
    });
  }

  /** The posts that can have a job: a published one still has it while it repeats or waits to be reposted. */
  getPostsWithJobs(organizationId: string) {
    return this._post.model.post.findMany({
      where: { organizationId, parentPostId: null, state: { in: ['QUEUE', 'PUBLISHED'] } },
      select: { id: true },
    });
  }

  /** What points at a row goes before that row. All of it or none of it. */
  eraseWorkspace(organizationId: string) {
    const where = { organizationId };
    const chat = { resourceId: organizationId };
    return this._transaction.model.$transaction(
      async (tx) => {
        await tx.publishAttempt.deleteMany({ where });
        await tx.targetTransition.deleteMany({ where });
        await tx.publishTarget.deleteMany({ where });
        await tx.postVariant.deleteMany({ where });
        await tx.composedPost.deleteMany({ where });
        await tx.captionBrief.deleteMany({ where });
        await tx.goldenScore.deleteMany({ where });
        await tx.approvalStep.deleteMany({ where });
        await tx.reportShare.deleteMany({ where });
        await tx.renewalReminder.deleteMany({ where });
        await tx.postOnceAlert.deleteMany({ where });
        await tx.pushSubscription.deleteMany({ where });
        await tx.connectionHealth.deleteMany({ where });
        await tx.importedPost.deleteMany({ where });
        await tx.importJob.deleteMany({ where });
        await tx.backfillPlan.deleteMany({ where });
        await tx.voiceProfile.deleteMany({ where });
        await tx.handleMapEntry.deleteMany({ where });
        await tx.brandFact.deleteMany({ where });

        await tx.errors.deleteMany({ where: { OR: [where, { post: where }] } });
        await tx.comments.deleteMany({ where: { OR: [where, { post: where }] } });
        await tx.tagsPosts.deleteMany({ where: { OR: [{ post: where }, { tag: { orgId: organizationId } }] } });
        await tx.automationRun.deleteMany({ where });
        await tx.automation.deleteMany({ where });
        await tx.post.deleteMany({ where });
        await tx.tags.deleteMany({ where: { orgId: organizationId } });

        await tx.exisingPlugData.deleteMany({ where: { integration: where } });
        await tx.plugs.deleteMany({ where });
        await tx.integrationsWebhooks.deleteMany({ where: { OR: [{ webhook: where }, { integration: where }] } });
        await tx.webhooks.deleteMany({ where });
        await tx.autoPost.deleteMany({ where });
        await tx.sets.deleteMany({ where });
        await tx.signatures.deleteMany({ where });
        await tx.thirdParty.deleteMany({ where });
        await tx.gitHub.deleteMany({ where });
        await tx.notifications.deleteMany({ where });

        await tx.oAuthAuthorization.deleteMany({ where: { OR: [where, { oauthApp: where }] } });
        await tx.oAuthSelfHostedAuthorization.deleteMany({ where: { oauthApp: where } });
        await tx.oAuthApp.deleteMany({ where });

        await tx.clippingClip.deleteMany({ where: { clipping: where } });
        await tx.clipping.deleteMany({ where });
        await tx.rendition.deleteMany({ where });
        await tx.media.deleteMany({ where });

        // With billing on, upstream keeps a scrambled channel ID, so a free
        // trial cannot be started twice with the same channel
        // (checkPreviousConnections). Without billing nothing reads it.
        if (!process.env.STRIPE_PUBLISHABLE_KEY) {
          await tx.integration.deleteMany({ where });
        }
        await tx.customer.deleteMany({ where: { orgId: organizationId } });

        // The assistant keeps its chats under the workspace ID
        const threads = await tx.mastra_threads.findMany({ where: chat, select: { id: true } });
        await tx.mastra_thread_state.deleteMany({ where: { threadId: { in: threads.map(({ id }) => id) } } });
        await tx.mastra_messages.deleteMany({ where: chat });
        await tx.mastra_observational_memory.deleteMany({ where: chat });
        await tx.mastra_workflow_snapshot.deleteMany({ where: chat });
        await tx.mastra_scorers.deleteMany({ where: chat });
        await tx.mastra_threads.deleteMany({ where: chat });
        await tx.mastra_resources.deleteMany({ where: { id: organizationId } });

        await tx.organization.updateMany({
          where: { id: organizationId },
          data: { name: 'Deleted workspace', description: null, apiKey: null },
        });
      },
      { maxWait: 10000, timeout: 120000 },
    );
  }

  /** What belongs to the person and not to a workspace. */
  eraseUser(userId: string) {
    const where = { userId };
    return this._transaction.model.$transaction(async (tx) => {
      await tx.pushSubscription.deleteMany({ where });
      await tx.oAuthAuthorization.deleteMany({ where });
      await tx.itemUser.deleteMany({ where });
      await tx.socialMediaAgencyNiche.deleteMany({ where: { agency: where } });
      await tx.socialMediaAgency.deleteMany({ where });
    });
  }

  /**
   * The accounts of an email address, for a person who asks us to erase their
   * data. An account deleted before D-168 is found by the scrambled address
   * upstream left on it.
   */
  async getAccounts(email: string) {
    const address = email.trim().toLowerCase();
    const scrambled = createHash('md5').update(address).digest('hex');
    const users = await this._user.model.user.findMany({
      where: {
        OR: [
          { email: { equals: address, mode: Prisma.QueryMode.insensitive } },
          { email: { startsWith: `deleted_${scrambled}_` } },
        ],
      },
      select: { id: true, email: true, deletedAt: true },
    });
    // An insensitive equals is an ILIKE in Postgres, where "_" and "%" match
    // anything (getUserByEmail): only the address itself counts here
    const own = users.filter((user) => user.email.toLowerCase() === address || user.email.startsWith(`deleted_${scrambled}_`));
    return Promise.all(
      own.map(async ({ id, deletedAt }) => {
        const workspaces = (
          await this._userOrg.model.userOrganization.findMany({
            where: {
              userId: id,
              role: Role.SUPERADMIN,
              // of a live account, only those Delete Account takes: one with another owner stays
              organization: deletedAt
                ? { deletedAt: { not: null } }
                : { deletedAt: null, users: { none: { userId: { not: id }, role: Role.SUPERADMIN } } },
            },
            select: { organizationId: true },
          })
        ).map(({ organizationId }) => organizationId);
        const otherMembers = await this._userOrg.model.userOrganization.count({ where: { organizationId: { in: workspaces }, userId: { not: id } } });
        return { id, deleted: !!deletedAt, workspaces, otherMembers };
      }),
    );
  }
}
