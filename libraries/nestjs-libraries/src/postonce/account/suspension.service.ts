import { Injectable } from '@nestjs/common';
import { SuspensionRepository } from '@gitroom/nestjs-libraries/postonce/account/suspension.repository';

/** Suspending a workspace and asking whether one is suspended (D-194). */
@Injectable()
export class SuspensionService {
  constructor(private _repository: SuspensionRepository) {}

  /** Throws when it cannot be read: the caller must then not publish. */
  isSuspended(organizationId: string) {
    return this._repository.isSuspended(organizationId);
  }

  /** The public pages of a post: gone while its workspace is suspended. */
  postIsOfSuspended(postId: string) {
    return this._repository.postIsOfSuspended(postId);
  }

  find(organizationId: string) {
    return this._repository.find(organizationId);
  }

  /** The mark first, so nothing new is claimed; then whatever was waiting is held. */
  async suspend(organizationId: string, reason: string, now = new Date()) {
    await this._repository.set(organizationId, now, reason);
    return this._repository.holdWaiting(organizationId, 'owner:suspend-workspace');
  }

  /** Held again first, so a post that slipped back into the queue meanwhile does not go out the moment the mark is gone. */
  async restore(organizationId: string) {
    const held = await this._repository.holdWaiting(organizationId, 'owner:suspend-workspace');
    await this._repository.set(organizationId, null, null);
    return held;
  }
}
