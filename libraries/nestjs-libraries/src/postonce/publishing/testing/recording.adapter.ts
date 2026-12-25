/**
 * TEST DOUBLE. A publish adapter that records every call and keeps a fake
 * "platform" of created posts keyed by idempotency key, so tests can count
 * duplicates. Never registered in production (no-test-doubles.test.ts).
 */
import type { PublishFailure } from '../errors';
import type { LookupResult, PublishAdapter, PublishRequest, PublishResult, VerifyResult } from '../adapter';

export type Script =
  | { kind: 'ok' }
  | { kind: 'processing' }
  | { kind: 'fail'; failure: PublishFailure; createsPost?: boolean }
  /** the request reaches the platform (post created or not), then the worker dies: the promise never settles */
  | { kind: 'hang'; createsPost: boolean }
  | { kind: 'throw'; error: unknown };

export class RecordingPublishAdapter implements PublishAdapter {
  readonly publishCalls: PublishRequest[] = [];
  readonly lookupCalls: PublishRequest[] = [];
  readonly verifyCalls: string[] = [];
  /** the platform side: idempotency key -> created posts (more than one = a duplicate) */
  readonly platformPosts = new Map<string, { externalId: string; live: boolean }[]>();
  private readonly scripts = new Map<string, Script[]>();
  lookupCertain = true;
  /** verify reports pending until the post is made live */
  liveOnVerify = true;
  /** verify answers that the platform cannot be read back (AR-2.10) */
  unverifiable = false;
  /** AR-5.3: hash of the content as stored now; `contentHash` answers it */
  currentHash = 'hash_approved';
  /** AR-5.3: when set, the content changes between the claim's check and the send */
  hashAtSend?: string;
  leaseMs?: number;

  constructor(
    readonly platform = 'bluesky',
    readonly displayName = 'Bluesky',
  ) {}

  /** queue behaviours for a target's next publish calls; default is ok */
  script(targetId: string, ...steps: Script[]) {
    this.scripts.set(targetId, [...(this.scripts.get(targetId) ?? []), ...steps]);
  }

  postsFor(idempotencyKey: string) {
    return this.platformPosts.get(idempotencyKey) ?? [];
  }

  totalPosts() {
    return [...this.platformPosts.values()].reduce((n, l) => n + l.length, 0);
  }

  private create(req: PublishRequest) {
    const list = this.platformPosts.get(req.idempotencyKey) ?? [];
    const post = { externalId: `ext_${req.targetId}_${list.length + 1}`, live: false };
    list.push(post);
    this.platformPosts.set(req.idempotencyKey, list);
    return post;
  }

  async publish(req: PublishRequest): Promise<PublishResult> {
    this.publishCalls.push(req);
    const queue = this.scripts.get(req.targetId) ?? [];
    const step = queue.shift() ?? { kind: 'ok' };
    if (req.approvedContentHash !== null && (this.hashAtSend ?? this.currentHash) !== req.approvedContentHash) {
      return {
        kind: 'failed',
        failure: { class: 'permanent', mayHavePosted: false, reconnect: false, reason: 'changed', userHint: 'check', raw: { code: 'content_changed' } },
      };
    }
    switch (step.kind) {
      case 'ok': {
        const p = this.create(req);
        return { kind: 'published', externalId: p.externalId, raw: { httpStatus: 200, body: { uri: p.externalId } } };
      }
      case 'processing': {
        const p = this.create(req);
        return { kind: 'processing', externalId: p.externalId, raw: { httpStatus: 202 } };
      }
      case 'fail':
        if (step.createsPost) this.create(req);
        return { kind: 'failed', failure: step.failure };
      case 'hang':
        if (step.createsPost) this.create(req);
        return new Promise<PublishResult>(() => undefined);
      case 'throw':
        throw step.error;
    }
  }

  async lookup(req: PublishRequest): Promise<LookupResult> {
    this.lookupCalls.push(req);
    const p = this.postsFor(req.idempotencyKey)[0];
    if (p) return { kind: 'found', externalId: p.externalId, raw: { httpStatus: 200 } };
    return { kind: 'not_found', certain: this.lookupCertain, raw: { httpStatus: 200, body: { posts: [] } } };
  }

  async verify(req: PublishRequest & { externalId: string }): Promise<VerifyResult> {
    this.verifyCalls.push(req.externalId);
    if (this.unverifiable)
      return { kind: 'unverifiable', permalink: `https://example.test/${req.externalId}`, reason: 'cannot read back', userHint: 'open it', raw: { httpStatus: 201 } };
    if (!this.liveOnVerify) return { kind: 'pending', raw: { httpStatus: 200 } };
    return { kind: 'live', permalink: `https://bsky.app/profile/owner/post/${req.externalId}`, raw: { httpStatus: 200 } };
  }

  async contentHash(_req: PublishRequest): Promise<string> {
    return this.currentHash;
  }
}
