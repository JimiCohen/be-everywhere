import { SUSPENDED } from '@gitroom/nestjs-libraries/postonce/account/suspension';
import { HttpException, Injectable } from '@nestjs/common';
import { afterReview, isReviewWorkspace, openReview, REVIEW_CLOSED, reviewClosed } from './review-workspace';
import { AUTOPOST_OFF, COMPOSER_OFF, platformsFor, limitsFor, platformOff, tooManyChannels, tooManyFiles, tooManyPosts, STORAGE_FULL, UPLOADS_OFF } from './workspace-limits';
import { WorkspaceLimitsRepository } from './workspace-limits.repository';

/** Enforces the workspace caps on the server (D-193). The owner's workspace has none. */
@Injectable()
export class WorkspaceLimitsService {
  /** Uploads running now, for the workspaces with a quota of files. */
  private _running = new Map<string, { bytes: number }[]>();

  constructor(private _repository: WorkspaceLimitsRepository) {}

  /** Refuses an upload where uploads are off or the quota of files is used up. */
  async mayUpload(organizationId: string, running = 0): Promise<void> {
    this.uploadsOn(organizationId);
    const files = limitsFor(organizationId, process.env)?.files;
    if (files !== undefined && (await this._repository.files(organizationId)) + running >= files) throw new HttpException(tooManyFiles(files), 403);
  }

  /** Refuses where uploads are off; asks nothing about the quota. */
  uploadsOn(organizationId: string): void {
    if (limitsFor(organizationId, process.env)?.uploads === false) throw new HttpException(UPLOADS_OFF, 403);
  }

  /** D-208: a workspace with a quota stores files only where they are measured, and has none made or fetched for it. */
  mayStoreUnmeasured(organizationId: string): void {
    this.uploadsOn(organizationId);
    if (limitsFor(organizationId, process.env)?.files !== undefined) throw new HttpException(UPLOADS_OFF, 403);
  }

  /** D-208: what is left for versions of files: how many and how many bytes. Null for a workspace without a quota. */
  async roomForVersions(organizationId: string): Promise<{ versions: number; bytes: number } | null> {
    const limits = limitsFor(organizationId, process.env);
    if (!limits) return null;
    if (limits.storage === undefined || limits.versions === undefined) return { versions: 0, bytes: 0 };
    const stored = await this._repository.stored(organizationId);
    return { versions: limits.versions - stored.versions, bytes: limits.storage - stored.bytes };
  }

  /**
   * D-208: takes a place in the quota for an upload that starts now, so uploads at the same moment cannot pass it together.
   * The caller gives it back. Without `announced`, its size is known only at the end, so it counts as the largest file
   * allowed. `others` gives the sizes of uploads that are open elsewhere (D-230), and is asked after the place is taken.
   */
  async startUpload(organizationId: string, announced?: number, others?: () => Promise<number[]>): Promise<() => void> {
    const limits = limitsFor(organizationId, process.env);
    const before = this._running.get(organizationId) ?? [];
    const place = { bytes: announced ?? limits?.fileSize ?? 0 };
    this._running.set(organizationId, [...before, place]);
    const done = () => {
      const left = (this._running.get(organizationId) ?? []).filter((p) => p !== place);
      if (left.length) this._running.set(organizationId, left);
      else this._running.delete(organizationId);
    };
    try {
      this.uploadsOn(organizationId);
      const open = [...before.map((p) => p.bytes), ...(limits?.files !== undefined && others ? await others() : [])];
      await this.mayUpload(organizationId, open.length);
      const taken = open.reduce((all, bytes) => all + bytes, place.bytes);
      if (limits?.fileSize && limits.storage && (await this._repository.stored(organizationId)).bytes + taken > limits.storage) throw new HttpException(STORAGE_FULL, 403);
    } catch (err) {
      done();
      throw err;
    }
    return done;
  }

  /** D-232: true when this workspace has a quota, so its uploads are counted. */
  hasQuota(organizationId: string): boolean {
    return limitsFor(organizationId, process.env)?.files !== undefined;
  }

  /** D-232: true while an upload of this workspace is running. */
  isUploading(organizationId: string): boolean {
    return this._running.has(organizationId);
  }

  /** D-208: the sentence for a time after a review workspace's last day, or null. */
  dateProblem(organizationId: string, dueAt: Date): string | null {
    return afterReview(organizationId, dueAt, process.env);
  }

  /** Refuses a new channel on a platform that is off or beyond the cap. A channel the workspace already has passes, so a token renewal is never refused. */
  async mayConnect(organizationId: string, provider: string, internalId: string, displayName = provider): Promise<void> {
    // D-194: a suspended workspace stores no channel and no new token, the owner's own included
    if (await this._repository.suspended(organizationId)) throw new HttpException(SUSPENDED, 403);
    // D-208: a review workspace that is shut renews none either
    if (reviewClosed([{ id: organizationId }], process.env)) throw new HttpException(REVIEW_CLOSED, 403);
    const limits = limitsFor(organizationId, process.env);
    if (!limits) return;
    if (await this._repository.hasChannel(organizationId, provider, internalId)) return;
    // D-195: only a platform proven to work on live, and not one that is switched off
    if (!platformsFor(organizationId, process.env)?.includes(provider)) throw new HttpException(platformOff(displayName), 403);
    await this.mayAddChannel(organizationId);
  }

  /** D-195: a capped workspace writes its posts in Schedule, where the caps are counted. Upstream's composer, the public API, the MCP tool and autopost all create posts through one method, which asks this. */
  mayUseOldComposer(organizationId: string): void {
    if (limitsFor(organizationId, process.env)) throw new HttpException(COMPOSER_OFF, 403);
  }

  /** D-195: the platforms this workspace may connect, null = any. */
  platforms(organizationId: string): string[] | null {
    return platformsFor(organizationId, process.env);
  }

  /** D-196: autopost is off for a capped workspace. */
  mayUseAutopost(organizationId: string): void {
    if (limitsFor(organizationId, process.env)?.autopost === false) throw new HttpException(AUTOPOST_OFF, 403);
  }

  /** True when autopost may run for this workspace: the worker asks this, where a refusal is a quiet stop. */
  autopostOn(organizationId: string): boolean {
    return limitsFor(organizationId, process.env)?.autopost !== false;
  }

  /** Refuses one more channel at the cap. Asked for every channel that is created, also the extra pages of one connection. */
  async mayAddChannel(organizationId: string): Promise<void> {
    const limits = limitsFor(organizationId, process.env);
    if (limits && (await this._repository.channels(organizationId)) >= limits.channels) throw new HttpException(tooManyChannels(limits.channels), 403);
  }

  /** The sentence to show when these posts would pass today's cap, or null when they fit. */
  async postsProblem(organizationId: string, posts: number, now = new Date()): Promise<string | null> {
    const limits = limitsFor(organizationId, process.env);
    if (!limits) return null;
    if (isReviewWorkspace(organizationId) && !openReview(organizationId, process.env)) return REVIEW_CLOSED;
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const already = await this._repository.postsScheduledSince(organizationId, dayStart);
    return already + posts > limits.postsPerDay ? tooManyPosts(limits.postsPerDay, already) : null;
  }
}
