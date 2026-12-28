import { SUSPENDED } from '@gitroom/nestjs-libraries/postonce/account/suspension';
import { HttpException, Injectable } from '@nestjs/common';
import { AUTOPOST_OFF, COMPOSER_OFF, platformsFor, limitsFor, platformOff, tooManyChannels, tooManyPosts, UPLOADS_OFF } from './workspace-limits';
import { WorkspaceLimitsRepository } from './workspace-limits.repository';

/** Enforces the workspace caps on the server (D-193). The owner's workspace has none. */
@Injectable()
export class WorkspaceLimitsService {
  constructor(private _repository: WorkspaceLimitsRepository) {}

  /** Refuses an upload where uploads are off. */
  mayUpload(organizationId: string): void {
    const limits = limitsFor(organizationId, process.env);
    if (limits && !limits.uploads) throw new HttpException(UPLOADS_OFF, 403);
  }

  /** Refuses a new channel on a platform that is off or beyond the cap. A channel the workspace already has passes, so a token renewal is never refused. */
  async mayConnect(organizationId: string, provider: string, internalId: string, displayName = provider): Promise<void> {
    // D-194: a suspended workspace stores no channel and no new token, the owner's own included
    if (await this._repository.suspended(organizationId)) throw new HttpException(SUSPENDED, 403);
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
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const already = await this._repository.postsScheduledSince(organizationId, dayStart);
    return already + posts > limits.postsPerDay ? tooManyPosts(limits.postsPerDay, already) : null;
  }
}
