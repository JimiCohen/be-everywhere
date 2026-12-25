import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

/** Data the preflight checks read (AR-2.11). No credential column is selected. */
@Injectable()
export class PreflightRepository {
  constructor(
    private _target: PrismaRepository<'publishTarget'>,
    private _rendition: PrismaRepository<'rendition'>,
  ) {}

  async facts(targetId: string) {
    const t = await this._target.model.publishTarget.findUnique({
      where: { id: targetId },
      select: {
        post: { select: { image: true } },
        variant: { select: { enabled: true, profileVersion: true, validation: true, format: true } },
        integration: {
          select: {
            disabled: true,
            deletedAt: true,
            refreshNeeded: true,
            inBetweenSteps: true,
            tokenExpiration: true,
            poHealth: { select: { state: true } },
          },
        },
      },
    });
    return t ? { postImage: t.post.image, variant: t.variant, integration: t.integration } : null;
  }

  /**
   * Public URLs the platform will fetch: the finished rendition for this
   * platform and format when one exists, otherwise the uploaded file.
   */
  async mediaUrls(organizationId: string, postImage: string | null, platform: string, format: string): Promise<string[] | null> {
    let items: { id?: string; path?: string }[] = [];
    try {
      const parsed = JSON.parse(postImage || '[]');
      items = Array.isArray(parsed) ? parsed : [];
    } catch {
      return null; // unreadable: the caller reports it, never a pass (D-023)
    }
    const ids = items.map((i) => i.id).filter((x): x is string => !!x);
    const renditions = ids.length
      ? await this._rendition.model.rendition.findMany({
          where: { organizationId, mediaId: { in: ids }, platform, format, status: 'completed', publicUrl: { not: null } },
          select: { mediaId: true, publicUrl: true },
        })
      : [];
    const byMedia = new Map(renditions.map((r) => [r.mediaId, r.publicUrl!]));
    return items.map((i) => (i.id && byMedia.get(i.id)) || i.path || '').filter(Boolean);
  }

  /** Posts on the account in the window ending at `dueAt`: already published plus those due before this one. */
  async postsInWindow(integrationId: string, targetId: string, dueAt: Date, windowSec: number) {
    const from = new Date(dueAt.getTime() - windowSec * 1000);
    return this._target.model.publishTarget.count({
      where: {
        integrationId,
        id: { not: targetId },
        OR: [
          { state: { in: ['publishing', 'processing', 'published', 'verified'] }, publishedAt: { gte: from, lte: dueAt } },
          { state: { in: ['publishing'] }, publishedAt: null, claimedAt: { gte: from, lte: dueAt } },
          { state: { in: ['scheduled', 'preflight_passed'] }, dueAt: { gte: from, lt: dueAt } },
        ],
      },
    });
  }
}
