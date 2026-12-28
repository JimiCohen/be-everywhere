import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

/** The counts the workspace caps compare against (D-193). Scoped by organization; no credential column is read. */
@Injectable()
export class WorkspaceLimitsRepository {
  constructor(
    private _organization: PrismaRepository<'organization'>,
    private _integration: PrismaRepository<'integration'>,
    private _target: PrismaRepository<'publishTarget'>,
  ) {}

  /** D-194. A workspace that cannot be found counts as suspended. */
  async suspended(organizationId: string) {
    const row = await this._organization.model.organization.findUnique({ where: { id: organizationId }, select: { suspendedAt: true } });
    return !row || !!row.suspendedAt;
  }

  channels(organizationId: string) {
    return this._integration.model.integration.count({ where: { organizationId, deletedAt: null } });
  }

  /** The same channel on the same platform: an ID alone could be another platform's. */
  async hasChannel(organizationId: string, provider: string, internalId: string) {
    return !!(await this._integration.model.integration.findFirst({ where: { organizationId, providerIdentifier: provider, internalId, deletedAt: null }, select: { id: true } }));
  }

  postsScheduledSince(organizationId: string, since: Date) {
    return this._target.model.publishTarget.count({ where: { organizationId, createdAt: { gte: since } } });
  }
}
