import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository, PrismaTransaction } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

/** What a draft holds: what the person typed, before any check. */
export interface DraftInput {
  localTime: string;
  timeZone: string;
  masterCaption: string;
  mediaIds: string[];
  variants: { integrationId: string; caption: string; settings?: Record<string, unknown>; locked?: boolean }[];
}

/** A composed post without a time it is scheduled for is a draft. It has no publish target, so nothing can send it (D-226). */
const draftWhere = (organizationId: string, id?: string, seen?: Date) => ({ organizationId, scheduledAt: null, deletedAt: null, ...(id ? { id } : {}), ...(seen ? { updatedAt: seen } : {}) }) satisfies Prisma.ComposedPostWhereInput;

/** Removes a draft; false when it is gone already, or was saved again after the person read it (`seen`). Inside the transaction that schedules it, one draft can be scheduled once. */
export async function removeDraft(tx: Pick<Prisma.TransactionClient, 'postVariant' | 'composedPost'>, organizationId: string, id: string, seen?: Date) {
  await tx.postVariant.deleteMany({ where: { organizationId, composedPost: draftWhere(organizationId, id, seen) } });
  return (await tx.composedPost.deleteMany({ where: draftWhere(organizationId, id, seen) })).count === 1;
}

/** Drafts of the Schedule screen (D-226). Every read and write is scoped by organization (AR-0.1); no credential column is read. */
@Injectable()
export class DraftRepository {
  constructor(
    private _composed: PrismaRepository<'composedPost'>,
    private _transaction: PrismaTransaction,
  ) {}

  count(organizationId: string) {
    return this._composed.model.composedPost.count({ where: draftWhere(organizationId) });
  }

  list(organizationId: string) {
    return this._composed.model.composedPost.findMany({
      where: draftWhere(organizationId),
      orderBy: [{ localTime: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        masterCaption: true,
        localTime: true,
        timeZone: true,
        brief: true,
        updatedAt: true,
        variants: {
          orderBy: { createdAt: 'asc' },
          select: { integrationId: true, fields: true, locked: true, integration: { select: { name: true, providerIdentifier: true, deletedAt: true } } },
        },
      },
    });
  }

  /** Saves new drafts, all of them or none. */
  create(organizationId: string, userId: string, drafts: DraftInput[]) {
    return this._transaction.model.$transaction(async (tx) => {
      const ids: string[] = [];
      for (const draft of drafts) {
        const { id } = await tx.composedPost.create({ data: { organizationId, createdById: userId, ...this.data(draft) }, select: { id: true } });
        await tx.postVariant.createMany({ data: this.variants(organizationId, id, draft) });
        ids.push(id);
      }
      return ids;
    });
  }

  /** Writes a draft again; false when it was saved by somebody else, scheduled or deleted meanwhile. */
  update(organizationId: string, id: string, draft: DraftInput, seen?: Date) {
    return this._transaction.model.$transaction(async (tx) => {
      const won = await tx.composedPost.updateMany({ where: draftWhere(organizationId, id, seen), data: this.data(draft) });
      if (won.count !== 1) return false;
      await tx.postVariant.deleteMany({ where: { organizationId, composedPostId: id } });
      await tx.postVariant.createMany({ data: this.variants(organizationId, id, draft) });
      return true;
    });
  }

  remove(organizationId: string, id: string) {
    return this._transaction.model.$transaction((tx) => removeDraft(tx, organizationId, id));
  }

  private data(draft: DraftInput) {
    return {
      masterCaption: draft.masterCaption,
      localTime: draft.localTime,
      timeZone: draft.timeZone,
      // the picked files belong to the whole draft, which may have no channel yet
      brief: { mediaIds: draft.mediaIds },
    };
  }

  /** The format and the version of the platform's rules are decided when it is scheduled. */
  private variants(organizationId: string, composedPostId: string, draft: DraftInput): Prisma.PostVariantCreateManyInput[] {
    return draft.variants.map((v) => ({
      organizationId,
      composedPostId,
      integrationId: v.integrationId,
      format: 'text',
      profileVersion: 0,
      locked: !!v.locked,
      fields: { caption: v.caption, choices: v.settings ?? null } as unknown as Prisma.InputJsonValue,
    }));
  }
}
