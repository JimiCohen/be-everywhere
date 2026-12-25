import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

const SELECT = { id: true, label: true, platform: true, handle: true } as const;

/** Who is who on each platform (ALL-3). Every read and write is scoped to the organization (AR-0.1). */
@Injectable()
export class HandleMapRepository {
  constructor(private _handles: PrismaRepository<'handleMapEntry'>) {}

  list(organizationId: string) {
    return this._handles.model.handleMapEntry.findMany({
      where: { organizationId },
      orderBy: [{ label: 'asc' }, { platform: 'asc' }],
      select: SELECT,
    });
  }

  save(organizationId: string, entry: { label: string; platform: string; handle: string }) {
    return this._handles.model.handleMapEntry.upsert({
      where: { organizationId_label_platform: { organizationId, label: entry.label, platform: entry.platform } },
      create: { organizationId, ...entry },
      update: { handle: entry.handle },
      select: SELECT,
    });
  }

  remove(organizationId: string, id: string) {
    return this._handles.model.handleMapEntry.deleteMany({ where: { id, organizationId } });
  }
}
