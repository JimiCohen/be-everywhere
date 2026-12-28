import type { FormatId } from '../profiles/profile.schema';
import type { Issue, MediaInfo } from '../validators/types';
import type { PublishFailure, RawResponse } from './errors';

/**
 * One publishing interface for every platform route (native, bridge, manual
 * assist). Adapters receive IDs only and load content and credentials
 * themselves (AR-8.7). Real adapters arrive in Phase 5; until one is
 * registered for a platform, a due target on it goes to needs_attention with a
 * plain-words reason instead of pretending to publish.
 */

export interface PublishRequest {
  targetId: string;
  organizationId: string;
  integrationId: string;
  postId: string;
  /** sent to the platform where it supports one, and used to find the post again (AR-2.13) */
  idempotencyKey: string;
  /**
   * AR-5.3: hash of the content the owner approved, or null when there is no
   * approval step. An adapter that loads the content must refuse to send
   * anything whose hash differs (`failed` with code `content_changed`).
   */
  approvedContentHash: string | null;
  /**
   * The ID the platform gave for the last call, for a lookup that can ask for
   * exactly that post. Left out whenever it could belong to an earlier call.
   */
  externalId?: string;
}

/** A connected account, by ID (AR-8.7). */
export type ChannelRef = Pick<PublishRequest, 'organizationId' | 'integrationId'>;

export type PostingOptions = { available: true; options: Record<string, unknown> } | { available: false; reason: string };

/** For a platform that asks the person to make choices before every post, on a screen it prescribes (D-183). */
export interface PostingScreen {
  /** what this account may choose now, read live from the platform; never holds a token */
  options(channel: ChannelRef): Promise<PostingOptions>;
  /** the settings to store for these choices, and what stands in the way of posting with them */
  check(channel: ChannelRef, choices: Record<string, unknown>, media: MediaInfo[]): Promise<{ settings: Record<string, unknown>; issues: Issue[] }>;
}

export type PublishResult =
  | { kind: 'published'; externalId: string; permalink?: string; raw: RawResponse }
  /** accepted, still processing on the platform side (video uploads, containers) */
  | { kind: 'processing'; externalId: string; raw: RawResponse }
  | { kind: 'failed'; failure: PublishFailure };

export type LookupResult =
  | { kind: 'found'; externalId: string; permalink?: string; raw: RawResponse }
  /** certain = the platform can prove absence (idempotency key or a complete recent-posts list) */
  | { kind: 'not_found'; certain: boolean; raw: RawResponse };

export type VerifyResult =
  | { kind: 'live'; permalink: string; raw: RawResponse }
  | { kind: 'pending'; raw: RawResponse }
  /**
   * The platform accepted the post but gives PostOnce no official way to read
   * it back (no read permission, a private chat). Never counted as verified:
   * the owner is asked to open the link and confirm (AR-2.10).
   */
  | { kind: 'unverifiable'; permalink?: string; reason: string; userHint: string; raw: RawResponse }
  | { kind: 'failed'; failure: PublishFailure };

export interface PublishAdapter {
  /** Postiz provider identifier, e.g. "bluesky" */
  readonly platform: string;
  readonly displayName: string;
  /** how long one claim may hold the target; defaults to DEFAULT_LEASE_MS */
  readonly leaseMs?: number;
  /** the profile formats with media it can send (D-182); none = text only */
  readonly mediaFormats?: readonly FormatId[];
  readonly posting?: PostingScreen;
  publish(req: PublishRequest): Promise<PublishResult>;
  /** does the post exist on the platform? by idempotency key, release ID or recent posts */
  lookup(req: PublishRequest): Promise<LookupResult>;
  /** fetch the live permalink (AR-2.10) */
  verify(req: PublishRequest & { externalId: string }): Promise<VerifyResult>;
  /** AR-5.3: hash of the content as it is stored now, computed like the approval hash */
  contentHash?(req: PublishRequest): Promise<string>;
}

export interface AdapterLookup {
  get(platform: string): PublishAdapter | undefined;
  displayName(platform: string): string;
}

export class AdapterRegistry implements AdapterLookup {
  private readonly adapters = new Map<string, PublishAdapter>();

  constructor(
    adapters: PublishAdapter[] = [],
    private readonly names: (platform: string) => string | undefined = () => undefined,
  ) {
    for (const a of adapters) this.register(a);
  }

  register(adapter: PublishAdapter) {
    if (this.adapters.has(adapter.platform)) throw new Error(`Two publish adapters for ${adapter.platform}`);
    this.adapters.set(adapter.platform, adapter);
  }

  get(platform: string) {
    return this.adapters.get(platform);
  }

  displayName(platform: string) {
    return this.adapters.get(platform)?.displayName ?? this.names(platform) ?? platform;
  }
}
