import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { NO_REMAKE } from '../account/workspace-limits';

export interface RenditionKey {
  mediaId: string;
  platform: string;
  format: string;
  profileVersion: number;
  part: number;
  /** "" for a rendition of one media file; a document's own key otherwise */
  variant?: string;
}

/** How long a build may hold a rendition before another worker may take it over (a crashed build). */
export const RENDITION_LEASE_MS = 60 * 60 * 1000;
const BUSY = 'This rendition is already being built.';

const json = (v: unknown) => (v === undefined ? undefined : (v as Prisma.InputJsonValue));

const STORED = {
  id: true,
  status: true,
  updatedAt: true,
  requestKey: true,
  publicUrl: true,
  probe: true,
  changes: true,
  issues: true,
  coverFrameSec: true,
  coverPublicUrl: true,
  reframe: true,
} as const;

/** A build's hold on a row: writes match `claimedAt`, so a build whose lease was taken over cannot overwrite the new one. */
export interface RenditionClaim {
  id: string;
  claimedAt: Date;
  /** a finished file was there before this rebuild; if the rebuild fails or waits for the owner, that file stays live */
  previous: boolean;
}

const TAKEN_OVER = 'This rendition was taken over by another build.';

/** Rendition records. Every read and write is scoped by organization (AR-0.1). */
@Injectable()
export class RenditionRepository {
  constructor(
    private _rendition: PrismaRepository<'rendition'>,
    private _media: PrismaRepository<'media'>,
  ) {}

  /**
   * Claims a rendition for building. A finished rendition built from the same request (`requestKey`) is
   * returned as `existing` and left untouched unless `replace` is set, so a file a scheduled post points
   * at is never wiped. A build already running (inside its lease) is refused, so two workers never build
   * the same rendition.
   */
  async start(
    organizationId: string,
    key: RenditionKey,
    extra: { requestKey: string; edit?: unknown; burnedCaptions?: boolean },
    /** `once`: a finished version is never made again (a workspace with a quota, D-208) */
    opts: { replace?: boolean; once?: boolean } = {},
  ): Promise<RenditionClaim | { id: string; existing: NonNullable<Awaited<ReturnType<RenditionRepository['find']>>> }> {
    const media = await this._media.model.media.findFirst({
      where: { id: key.mediaId, organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!media) throw new Error('Media not found in this organization.');

    const claimedAt = new Date();
    const running = {
      status: 'running' as const,
      progress: 0,
      error: null,
      proposal: Prisma.DbNull,
      edit: extra.edit ? json(extra.edit) : Prisma.DbNull,
      burnedCaptions: !!extra.burnedCaptions,
      updatedAt: claimedAt,
    };
    const found = await this.find(organizationId, key);
    if (!found) {
      try {
        const row = await this._rendition.model.rendition.create({ data: { organizationId, ...key, variant: key.variant ?? '', ...running }, select: { id: true } });
        return { id: row.id, claimedAt, previous: false };
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002') throw new Error(BUSY);
        throw e;
      }
    }
    const finished = found.status === 'completed' && !!found.publicUrl;
    if (finished && !opts.replace && found.requestKey === extra.requestKey) return { id: found.id, existing: found };
    if (finished && opts.once) {
      await this._rendition.model.rendition.updateMany({ where: { id: found.id, organizationId }, data: { error: NO_REMAKE } });
      throw new Error(NO_REMAKE);
    }
    if (found.status === 'running' && Date.now() - found.updatedAt.getTime() < RENDITION_LEASE_MS) throw new Error(BUSY);
    // claim only if nobody changed the row since it was read
    const claimed = await this._rendition.model.rendition.updateMany({
      where: { id: found.id, organizationId, updatedAt: found.updatedAt },
      // what an interrupted build had set aside no longer counts
      data: { ...running, ...(finished ? {} : { probe: Prisma.DbNull }) },
    });
    if (claimed.count === 0) throw new Error(BUSY);
    return { id: found.id, claimedAt, previous: finished };
  }

  private find(organizationId: string, key: RenditionKey) {
    return this._rendition.model.rendition.findUnique({
      where: { mediaId_platform_format_profileVersion_part_variant: { ...key, variant: key.variant ?? '' }, organizationId },
      select: STORED,
    });
  }

  /**
   * Writes to a claimed row; refused when another build took the row over. Each write renews the lease
   * and moves the claim's token forward, so a long build that reports progress keeps its row.
   */
  private async write(organizationId: string, claim: RenditionClaim, data: Prisma.RenditionUpdateInput) {
    const at = new Date(Math.max(Date.now(), claim.claimedAt.getTime() + 1));
    const done = await this._rendition.model.rendition.updateMany({
      where: { id: claim.id, organizationId, updatedAt: claim.claimedAt },
      data: { ...data, updatedAt: at },
    });
    if (done.count === 0) throw new Error(TAKEN_OVER);
    claim.claimedAt = at;
  }

  /** Percent done (0 to 99) while the build runs; 100 is written only with the finished file. */
  progress(organizationId: string, claim: RenditionClaim, percent: number) {
    return this.write(organizationId, claim, { progress: Math.max(0, Math.min(99, Math.floor(percent))) });
  }

  /** Puts the size of a version on its row before it is stored, so builds that run at once count each other (D-213). For a version that was not finished before. */
  reserve(organizationId: string, claim: RenditionClaim, probe: unknown) {
    return this.write(organizationId, claim, { probe: json(probe) });
  }

  complete(
    organizationId: string,
    claim: RenditionClaim,
    r: { requestKey: string; path: string; publicUrl: string; probe: unknown; changes: unknown; issues: unknown; coverFrameSec?: number; coverPublicUrl?: string; reframe?: unknown; sources?: string[] },
  ) {
    return this.write(organizationId, claim, {
      status: 'completed',
      progress: 100,
      requestKey: r.requestKey,
      path: r.path,
      publicUrl: r.publicUrl,
      probe: json(r.probe),
      changes: json(r.changes),
      issues: json(r.issues),
      coverFrameSec: r.coverFrameSec ?? null,
      coverPublicUrl: r.coverPublicUrl ?? null,
      reframe: r.reframe ? json(r.reframe) : Prisma.DbNull,
      sources: r.sources ? json(r.sources) : Prisma.DbNull,
      error: null,
    });
  }

  /**
   * The owner must choose (a duration proposal) or change something; no new file is offered.
   * After a rebuild the earlier file stays live and the row stays completed, with the question beside it.
   */
  waitForOwner(organizationId: string, claim: RenditionClaim, r: { error: string; issues: unknown; proposal?: unknown }) {
    const proposal = r.proposal ? json(r.proposal) : Prisma.DbNull;
    return this.write(
      organizationId,
      claim,
      claim.previous
        ? { status: 'completed', progress: 100, error: r.error, proposal }
        : { status: 'paused', error: r.error, issues: json(r.issues), proposal, path: null, publicUrl: null },
    );
  }

  /** A failed rebuild keeps the earlier file live and records why the rebuild failed. */
  fail(organizationId: string, claim: RenditionClaim, r: { error: string; issues?: unknown }) {
    return this.write(
      organizationId,
      claim,
      claim.previous
        ? { status: 'completed', progress: 100, error: r.error }
        : { status: 'failed', error: r.error, issues: json(r.issues), path: null, publicUrl: null, probe: Prisma.DbNull },
    );
  }

  /** The media file a build reads: only a live file of this organization (AR-0.1). */
  mediaForBuild(organizationId: string, mediaId: string) {
    return this._media.model.media.findFirst({
      where: { id: mediaId, organizationId, deletedAt: null },
      select: { id: true, name: true, path: true },
    });
  }

  /** Adds a made picture (a quote card) to the media library, as the upstream media repository saves uploads. */
  saveMedia(organizationId: string, name: string, path: string) {
    return this._media.model.media.create({
      data: { organization: { connect: { id: organizationId } }, name, path, originalName: name },
      select: { id: true, name: true, path: true },
    });
  }

  listForMedia(organizationId: string, mediaId: string) {
    return this._rendition.model.rendition.findMany({
      where: { organizationId, mediaId },
      orderBy: [{ platform: 'asc' }, { format: 'asc' }, { part: 'asc' }, { profileVersion: 'desc' }],
    });
  }
}
