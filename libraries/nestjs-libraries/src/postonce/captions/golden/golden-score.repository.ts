import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import type { GoldenScoreRow } from './run';

@Injectable()
export class GoldenScoreRepository {
  constructor(private _goldenScore: PrismaRepository<'goldenScore'>) {}

  /** Stores one golden run's scores for an organization (AR-0.1). */
  saveRun(organizationId: string, rows: GoldenScoreRow[]) {
    return this._goldenScore.model.goldenScore.createMany({
      data: rows.map((r) => ({
        organizationId,
        runId: r.runId,
        caseId: r.caseId,
        platform: r.platform,
        model: r.model,
        scores: r.scores as unknown as Prisma.InputJsonObject,
      })),
      // re-saving a run keeps the first score per case and platform
      skipDuplicates: true,
    });
  }

  getRun(organizationId: string, runId: string) {
    return this._goldenScore.model.goldenScore.findMany({
      where: { organizationId, runId },
      orderBy: [{ caseId: 'asc' }, { platform: 'asc' }],
    });
  }
}
