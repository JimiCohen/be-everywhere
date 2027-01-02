import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

/** What the compose flow reads besides channels: saved brand facts and the picked media with their renditions. Scoped by organization (AR-0.1). */
@Injectable()
export class ComposeRepository {
  constructor(
    private _brandFact: PrismaRepository<'brandFact'>,
    private _media: PrismaRepository<'media'>,
  ) {}

  async brandFacts(organizationId: string) {
    const rows = await this._brandFact.model.brandFact.findMany({ where: { organizationId }, orderBy: { createdAt: 'asc' }, select: { fact: true } });
    return rows.map((r) => r.fact);
  }

  /** The library's own files for these IDs, in that order; a deleted one is missing (D-226). */
  async files(organizationId: string, ids: string[]) {
    if (!ids.length) return [];
    const rows = await this._media.model.media.findMany({ where: { organizationId, id: { in: ids }, deletedAt: null }, select: { id: true, path: true } });
    return ids.flatMap((id) => rows.filter((m) => m.id === id));
  }

  async media(organizationId: string, ids: string[]) {
    const rows = await this._media.model.media.findMany({
      where: { organizationId, id: { in: ids }, deletedAt: null },
      select: {
        id: true,
        type: true,
        alt: true,
        poRenditions: {
          where: { organizationId, part: 0, variant: '' },
          // after a change of the platform's rules a file has versions of both: the newest is used
          orderBy: { profileVersion: 'desc' },
          select: { platform: true, format: true, status: true, probe: true, publicUrl: true },
        },
      },
    });
    return rows.map(({ poRenditions, ...m }) => ({ ...m, renditions: poRenditions }));
  }
}
