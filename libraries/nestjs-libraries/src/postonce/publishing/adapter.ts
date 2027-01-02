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

/** What the choices come to: the settings to store, and what stands in the way. */
export type PostingChoices = { settings: Record<string, unknown>; issues: Issue[] };

/** not_listed = the platform shows no invitation for this name: declined, or the person does not allow it */
export type CollaboratorStatus = { name: string; status: 'accepted' | 'waiting' | 'not_listed' };

/** For a platform where other accounts can be invited to share a post (D-200). */
export interface PostCollaborators {
  /** the people named in a post's stored settings */
  names(settings: string | null): string[];
  /** what became of each invitation, read live; throws when the platform does not say */
  statuses(req: PublishRequest & { externalId: string }): Promise<CollaboratorStatus[]>;
}

/** For a platform with choices of its own for every post: asked for by the platform (D-183), or offered by it (D-200). */
export interface PostingScreen {
  /** what this account may choose now, read live from the platform; never holds a token */
  options(channel: ChannelRef): Promise<PostingOptions>;
  /** the settings to store for these choices, and what stands in the way of posting with them */
  check(channel: ChannelRef, choices: Record<string, unknown>, media: MediaInfo[]): Promise<PostingChoices>;
}

export type PublishResult =
  | { kind: 'published'; externalId: string; permalink?: string; raw: RawResponse }
  /** accepted, still processing on the platform side (video uploads, containers) */
  | { kind: 'processing'; externalId: string; raw: RawResponse }
  | { kind: 'failed'; failure: PublishFailure };

export type LookupResult =
  | { kind: 'found'; externalId: string; permalink?: string; raw: RawResponse }
  /** certain = the platform can prove absence (idempotency key or a complete recent-posts list); never = it cannot say later either; reconnect = it refused the token */
  | { kind: 'not_found'; certain: boolean; never?: boolean; reconnect?: boolean; raw: RawResponse };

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

/** A post that is on the account now, made here or not, as the platform lists it (D-209). */
export interface OwnPost {
  id: string;
  text: string;
  /** a picture of it at the platform; the address stops working after a while */
  picture: string | null;
  at: string | null;
  permalink: string | null;
}

/** One number the platform gives for a post, in the platform's own word. */
export interface PostNumber {
  name: string;
  count: number;
}

/** A post with the platform's numbers (D-228). One it does not give is left out, never shown as zero. */
export interface RankedPost extends OwnPost {
  /** it has pictures or a video */
  files: boolean;
  numbers: PostNumber[];
  /** the platform did not answer for this post now, which is not the same as having no numbers */
  unread?: boolean;
  /** what the posts of this account are put in order by; null = no number */
  rank: number | null;
}

/** The connection works, but without the permission to read numbers: posts go out, and renewing its token would not help. */
export class NumbersNotAllowed extends Error {}

/** The posts of an account with their numbers, and in words what they are put in order by. */
export interface BestPosts {
  by: string;
  posts(channel: ChannelRef): Promise<RankedPost[]>;
}

export interface PublishAdapter {
  /** Postiz provider identifier, e.g. "bluesky" */
  readonly platform: string;
  readonly displayName: string;
  /** how long one claim may hold the target; defaults to DEFAULT_LEASE_MS */
  readonly leaseMs?: number;
  /** the profile formats with media it can send (D-182); none = text only */
  readonly mediaFormats?: readonly FormatId[];
  readonly posting?: PostingScreen;
  readonly collaborators?: PostCollaborators;
  /** the latest posts of the account, where the platform lists them (D-209); with `renew` false a refused login is left as it is */
  readonly recent?: (channel: ChannelRef, renew?: boolean) => Promise<OwnPost[]>;
  /** how long a list of posts is kept, where all accounts share one quota at the platform */
  readonly keepPostsMs?: number;
  /** the same with the numbers the platform gives for each (D-228) */
  readonly best?: BestPosts;
  /** the kinds of account the platform's connection lets in, when it lets in only some: then nobody has to be asked (D-200) */
  readonly accountTypes?: readonly string[];
  /**
   * true = it prepares the post first and calls `sending` right before the one call that publishes (D-200). For the
   * others the engine marks the call as started before `publish`.
   */
  readonly preparesFirst?: boolean;
  /** `sending` answers false when the claim is gone: then nothing may be sent */
  publish(req: PublishRequest, sending?: () => Promise<boolean>): Promise<PublishResult>;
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
