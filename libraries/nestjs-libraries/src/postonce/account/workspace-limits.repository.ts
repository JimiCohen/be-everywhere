import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { versionBytes } from './workspace-limits';

/** The counts the workspace caps compare against (D-193). Scoped by organization; no credential column is read. */
@Injectable()
export class WorkspaceLimitsRepository {
  constructor(
    private _organization: PrismaRepository<'organization'>,
    private _integration: PrismaRepository<'integration'>,
    private _target: PrismaRepository<'publishTarget'>,
    private _media: PrismaRepository<'media'>,
    private _rendition: PrismaRepository<'rendition'>,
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

  /** Every file ever stored for the workspace, deleted ones too: deleting one hides it and frees no space (D-208). */
  files(organizationId: string) {
    return this._media.model.media.count({ where: { organizationId } });
  }

  /** The bytes of all files and their versions, deleted files too, and the number of versions (D-208). */
  async stored(organizationId: string) {
    const [files, versions] = await Promise.all([
      this._media.model.media.aggregate({ where: { organizationId }, _sum: { fileSize: true } }),
      this._rendition.model.rendition.findMany({ where: { organizationId }, select: { probe: true } }),
    ]);
    const sizes = versions.map((v) => versionBytes(v.probe));
    return { bytes: (files._sum.fileSize ?? 0) + sizes.reduce((all, size) => all + size, 0), versions: versions.length };
  }

  postsScheduledSince(organizationId: string, since: Date) {
    return this._target.model.publishTarget.count({ where: { organizationId, createdAt: { gte: since } } });
  }
}
