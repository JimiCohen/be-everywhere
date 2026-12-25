import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import type { BriefCache, ContentBrief } from './brief';

/** Content briefs kept in Postgres by source hash, per organization (AR-0.1). Replaces MemoryBriefCache in the app. */
@Injectable()
export class CaptionBriefRepository {
  constructor(private _brief: PrismaRepository<'captionBrief'>) {}

  forOrganization(organizationId: string): BriefCache {
    const model = this._brief.model.captionBrief;
    return {
      get: async (hash) => {
        const row = await model.findUnique({ where: { organizationId_hash: { organizationId, hash } }, select: { brief: true } });
        return (row?.brief as unknown as ContentBrief | undefined) ?? undefined;
      },
      set: async (hash, brief) => {
        const json = brief as unknown as Prisma.InputJsonObject;
        await model.upsert({
          where: { organizationId_hash: { organizationId, hash } },
          create: { organizationId, hash, brief: json },
          update: { brief: json },
          select: { id: true },
        });
      },
    };
  }
}
