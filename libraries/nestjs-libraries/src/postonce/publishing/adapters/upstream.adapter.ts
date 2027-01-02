import type { BestPosts, ChannelRef, CollaboratorStatus, LookupResult, OwnPost, PostCollaborators, PostingChoices, PostingOptions, PostingScreen, PostNumber, PublishAdapter, PublishRequest, PublishResult, RankedPost, VerifyResult } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import { classifyHttpFailure, classifyThrown, contentChanged, type PublishFailure } from '../errors';
import type { FormatId } from '../../profiles/profile.schema';
import type { MediaInfo } from '../../validators/types';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Publishes through the existing upstream `SocialProvider` classes
 * (integrations/social) instead of rewriting them. What differs per platform,
 * how to find a post again (AR-2.13) and how to fetch it live (AR-2.10), sits
 * in a small `PlatformChecks` per platform. Nothing here names a platform.
 */

/** The connected account, as the platform checks need it. The token never leaves the adapter: not logged, not returned. */
export interface AccountRef {
  /** the platform's own account ID (Bluesky DID, X user ID, LinkedIn person ID, Mastodon account ID, Telegram handle) */
  internalId: string;
  /** the account's handle or username, when upstream stored one */
  profile: string | null;
  token: string;
}

/** The upstream post row a target publishes, as stored now. */
export interface PublishSource {
  postId: string;
  content: string;
  image: string | null;
  settings: string | null;
  /** deleted in the calendar after it was scheduled */
  deleted: boolean;
  /** when the target was scheduled: a lookup only counts platform posts made after it */
  since: Date;
}

export interface UpstreamGateway {
  source(req: PublishRequest): Promise<PublishSource>;
  account(channel: ChannelRef): Promise<AccountRef>;
  /** the account with a new token, after the platform rejected the stored one; null when it cannot be renewed */
  renew(channel: ChannelRef): Promise<AccountRef | null>;
  /**
   * One call to the upstream provider's `post`, with `message` as the text; returns the platform's post ID and URL.
   * `pending` calls its `postPending` instead: it hands the post over and returns the platform's receipt.
   */
  post(req: PublishRequest, source: PublishSource, message: string, pending?: boolean): Promise<{ postId: string; releaseURL: string; pendingData?: unknown }>;
  /**
   * For a provider that prepares a post, waits, and then publishes it with one last call. `publishes` says whether the
   * provider's next step is that call; `sending` is asked right before it. Whatever goes wrong earlier is thrown as
   * `NothingSent`.
   */
  postInSteps(
    req: PublishRequest,
    source: PublishSource,
    message: string,
    steps: { publishes(pendingData: unknown): boolean; resumes?: boolean; sending(): Promise<boolean> },
  ): Promise<{ postId: string; releaseURL: string }>;
}

/** It failed before the call that publishes, so there is no post and a new try cannot make a second one. */
export class NothingSent extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
  }
}

/** Our own caution, not a platform limit: how long an unclear publishing call gets to show its post before the next try. */
export const SETTLE_SEC = 5 * 60;

/** The platform did not finish preparing the media in the time a publish call has. */
export class StillPreparing extends Error {}

/** An upload in pieces did not finish in the time a publish call has. */
export class UploadTooSlow extends Error {}

/** What a lookup or verification needs. `text` is the approved plain text, `settings` the stored provider settings. */
export interface CheckContext {
  account: AccountRef;
  text: string;
  since: Date;
  settings?: Record<string, unknown>;
  /** the addresses of the post's pictures or video */
  files?: string[];
  /** the ID the platform gave for the call in question, when it gave one */
  externalId?: string;
}

/** Thrown by a check when the platform rejects the token: it is renewed once and the check runs again. */
export class TokenRejected extends Error {
  /** as upstream's RefreshToken failure, so `classifyThrown` asks for a reconnect */
  readonly type = 'refresh_token';
}

export interface PlatformChecks {
  /** Postiz provider identifier */
  platform: string;
  displayName: string;
  leaseMs?: number;
  /** the text in the form the upstream provider expects, when it differs from plain text */
  message?(text: string): string;
  /** the profile formats with media it can send; none = text only */
  mediaFormats?: readonly FormatId[];
  /** the platform takes the post and finishes it later: its receipt, from the provider's `pendingData` */
  receipt?(pendingData: unknown): string | undefined;
  /**
   * The provider prepares the post, waits for the platform and publishes it with one last call (`postInSteps`): does
   * its next step with this data publish, or only prepare more?
   */
  publishes?(pendingData: unknown): boolean;
  /** the last call sends one upload in pieces: after trouble it goes on where it stopped, and cannot make a second post */
  resumes?: boolean;
  /** the kinds of account the connection lets in, when it lets in only some */
  accountTypes?: readonly string[];
  /** why a post with these settings must not be sent, checked right before the call */
  refuse?(settings: Record<string, unknown>): Pick<PublishFailure, 'reason' | 'userHint'> | null;
  /** the platform's own reading of an error its provider threw; null leaves it to `classifyThrown`. `called`: the call that publishes was made */
  failure?(err: unknown, called?: boolean): PublishFailure | null;
  /** the provider makes the publishing call once, and a refusal that `failure` reads as clear proves that there is no post */
  refusalIsFinal?: boolean;
  /** the choices the platform wants from the person before every post (D-183) */
  posting?: {
    ruleId: string;
    options(account: AccountRef): Promise<PostingOptions>;
    check(options: Record<string, unknown>, choices: Record<string, unknown>, media: MediaInfo[]): PostingChoices;
  };
  /** other accounts that share the post (IG-9) */
  collaborators?: {
    names(settings: Record<string, unknown>): string[];
    statuses(ctx: CheckContext, externalId: string): Promise<CollaboratorStatus[]>;
  };
  /** the latest posts of the account (D-209) */
  recent?(account: AccountRef): Promise<OwnPost[]>;
  /** how long a list of posts is kept, where all accounts share one quota at the platform */
  keepPostsMs?: number;
  /** the same with the numbers of each (D-228) */
  best?: { by: string; posts(account: AccountRef): Promise<RankedPost[]> };
  lookup(ctx: CheckContext): Promise<LookupResult>;
  verify(ctx: CheckContext, externalId: string): Promise<VerifyResult>;
}

export class UpstreamPublishAdapter implements PublishAdapter {
  readonly platform: string;
  readonly displayName: string;
  readonly leaseMs?: number;
  readonly mediaFormats?: readonly FormatId[];
  readonly posting?: PostingScreen;
  readonly collaborators?: PostCollaborators;
  readonly recent?: PublishAdapter['recent'];
  readonly best?: BestPosts;
  readonly keepPostsMs?: number;
  readonly accountTypes?: readonly string[];
  readonly preparesFirst: boolean;

  constructor(
    private readonly checks: PlatformChecks,
    private readonly gateway: UpstreamGateway,
  ) {
    this.platform = checks.platform;
    this.displayName = checks.displayName;
    this.leaseMs = checks.leaseMs;
    this.mediaFormats = checks.mediaFormats;
    this.accountTypes = checks.accountTypes;
    this.keepPostsMs = checks.keepPostsMs;
    this.preparesFirst = !!checks.publishes;
    const { posting, collaborators, recent, best } = checks;
    if (recent) this.recent = (channel, renew) => this.withAccount(channel, recent, renew);
    if (best) this.best = { by: best.by, posts: (channel) => this.withAccount(channel, best.posts) };
    if (collaborators) {
      this.collaborators = {
        names: (settings) => collaborators.names(settingsOf({ settings })),
        statuses: (req) => this.check(req, (ctx) => collaborators.statuses(ctx, req.externalId)),
      };
    }
    if (posting) {
      const options = (channel: ChannelRef) => this.postingOptions(channel, posting.options);
      this.posting = {
        options,
        check: async (channel, choices, media) => {
          const now = await options(channel);
          if ('reason' in now) return { settings: {}, issues: [{ ruleId: posting.ruleId, severity: 'block', message: now.reason }] };
          return posting.check(now.options, choices, media);
        },
      };
    }
  }

  /** Runs `use` with the stored token. One the platform rejects is renewed once, as for a post. */
  private async withAccount<T>(channel: ChannelRef, use: (account: AccountRef) => Promise<T>, renew = true): Promise<T> {
    const account = await this.gateway.account(channel);
    try {
      return await use(account);
    } catch (e) {
      const renewed = renew && e instanceof TokenRejected ? await this.gateway.renew(channel) : null;
      if (!renewed) throw e;
      return use(renewed);
    }
  }

  private async postingOptions(channel: ChannelRef, read: (account: AccountRef) => Promise<PostingOptions>): Promise<PostingOptions> {
    try {
      return await this.withAccount(channel, read);
    } catch (e) {
      const f = classifyThrown(e, this.displayName);
      const reason = f.reconnect
        ? `${f.reason} Reconnect your ${this.displayName} account, then come back to this post.`
        : `${BRAND.name} could not read from ${this.displayName} what this account may post. Try again in a minute.`;
      return { available: false, reason };
    }
  }

  async contentHash(req: PublishRequest): Promise<string> {
    const source = await this.gateway.source(req);
    if (source.deleted) throw new Error('the post was deleted');
    return approvalHash(approvedContentOf(source));
  }

  async publish(req: PublishRequest, sending: () => Promise<boolean> = async () => true): Promise<PublishResult> {
    const name = this.displayName;
    const source = await this.gateway.source(req);
    if (source.deleted) {
      return {
        kind: 'failed',
        failure: {
          class: 'permanent',
          mayHavePosted: false,
          reconnect: false,
          reason: `This ${name} post was deleted, so ${BRAND.name} did not publish it.`,
          userHint: 'Schedule it again if you still want it posted. Or skip it.',
          raw: { code: 'post_deleted' },
        },
      };
    }
    // AR-5.3: the content checked here is exactly the content sent below
    if (req.approvedContentHash !== null && approvalHash(approvedContentOf(source)) !== req.approvedContentHash) {
      const { code, reason, userHint } = contentChanged(name);
      return { kind: 'failed', failure: { class: 'permanent', mayHavePosted: false, reconnect: false, reason, userHint, raw: { code } } };
    }

    const refused = this.checks.refuse?.(settingsOf(source));
    if (refused) return { kind: 'failed', failure: { class: 'permanent', mayHavePosted: false, reconnect: false, ...refused, raw: { code: 'refused_settings' } } };

    const message = this.checks.message ? this.checks.message(source.content) : source.content;
    let res: Awaited<ReturnType<UpstreamGateway['post']>>;
    try {
      const { publishes, resumes } = this.checks;
      res = publishes
        ? await this.gateway.postInSteps(req, source, message, { publishes, resumes, sending })
        : await this.gateway.post(req, source, message, !!this.checks.receipt);
    } catch (e) {
      if (!this.checks.publishes) return { kind: 'failed', failure: this.failureOf(e) };
      return { kind: 'failed', failure: await this.stepFailed(req, e) };
    }
    const receipt = this.checks.receipt?.(res?.pendingData);
    if (receipt) return { kind: 'processing', externalId: receipt, raw: { code: 'accepted', body: { receipt } } };
    if (!res?.postId) {
      // the provider returned without an ID: it may still have posted, so the engine asks the platform first
      return { kind: 'failed', failure: classifyHttpFailure({ code: 'no_post_id', body: res ?? null }, name) };
    }
    return {
      kind: 'published',
      externalId: res.postId,
      ...(res.releaseURL ? { permalink: res.releaseURL } : {}),
      raw: { code: 'created', body: { postId: res.postId, releaseURL: res.releaseURL } },
    };
  }

  private failureOf(e: unknown): PublishFailure {
    return this.checks.failure?.(e) ?? classifyThrown(e, this.displayName);
  }

  /** A failure of `postInSteps`, where it is known whether the publishing call was made. */
  private async stepFailed(req: PublishRequest, e: unknown): Promise<PublishFailure> {
    const name = this.displayName;
    const known = e instanceof NothingSent ? null : this.checks.failure?.(e, true);
    // The platform answers some errors and publishes anyway, and the provider may have made the call more than once: only a
    // refused token is taken at its word, and a refusal from a platform where neither happens (`refusalIsFinal`). A next
    // try waits, so that a post which is out there can be seen before it.
    const answer = known ?? classifyThrown(e, name);
    const believed = !!known && (known.reconnect || (!!this.checks.refusalIsFinal && !known.mayHavePosted));
    const f = e instanceof NothingSent ? this.nothingSent(e.reason) : believed ? answer : { ...answer, mayHavePosted: true, retryAfterSec: Math.max(answer.retryAfterSec ?? 0, SETTLE_SEC) };
    // a refresh_token failure was already renewed once, or could not be, by the gateway
    const { type } = ((e instanceof NothingSent ? e.reason : e) ?? {}) as { type?: string };
    if (!f.reconnect || type === 'refresh_token') return f;
    // the provider did not see that the token was refused: renew it as for any refused token, or mark the channel for a reconnect
    if (!(await this.gateway.renew(req))) return f;
    return { ...f, class: 'transient', reconnect: false, userHint: `${BRAND.name} renewed the connection and tries again shortly.` };
  }

  /** An error from before the publishing call: nothing is out there, so what cannot be explained is simply tried again. */
  private nothingSent(e: unknown): PublishFailure {
    const name = this.displayName;
    const userHint = `Nothing was posted. ${BRAND.name} tries again shortly.`;
    if (e instanceof StillPreparing) {
      return { class: 'transient', mayHavePosted: false, reconnect: false, reason: `${name} was still working on the media of this post after several minutes.`, userHint, raw: { code: 'still_preparing' } };
    }
    if (e instanceof UploadTooSlow) {
      // the next try starts from the first byte, so it is not made by itself
      return { class: 'permanent', mayHavePosted: false, reconnect: false, reason: `The upload to ${name} took too long, so ${BRAND.name} stopped it. Nothing was posted.`, userHint: 'Retry later, or use a smaller video.', raw: { code: 'upload_too_slow' } };
    }
    const f = this.failureOf(e);
    if (!f.mayHavePosted) return f;
    return { ...f, class: 'transient', mayHavePosted: false, reason: `${name} had a problem before the post was made.`, userHint };
  }

  private async check<T>(req: PublishRequest, run: (ctx: CheckContext) => Promise<T>): Promise<T> {
    const source = await this.gateway.source(req);
    return this.withAccount(req, (account) =>
      run({ account, text: source.content, since: source.since, settings: settingsOf(source), files: filesOf(source), ...(req.externalId ? { externalId: req.externalId } : {}) }),
    );
  }

  async lookup(req: PublishRequest): Promise<LookupResult> {
    return this.check(req, (ctx) => this.checks.lookup(ctx));
  }

  async verify(req: PublishRequest & { externalId: string }): Promise<VerifyResult> {
    return this.check(req, (ctx) => this.checks.verify(ctx, req.externalId));
  }
}

function settingsOf(source: Pick<PublishSource, 'settings'>): Record<string, unknown> {
  try {
    return JSON.parse(source.settings || '{}') ?? {};
  } catch {
    return {};
  }
}

function filesOf(source: Pick<PublishSource, 'image'>): string[] {
  try {
    return (JSON.parse(source.image || '[]') as { path?: string }[]).flatMap((m) => m.path ?? []);
  } catch {
    return [];
  }
}

// ---------- helpers shared by the platform checks ----------

/** The subset of `fetch` the checks use, so tests can answer with recorded fixtures. */
export type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export async function getJson(http: Http, url: string, headers?: Record<string, string>): Promise<{ status: number; body: unknown; retryAfterSec?: number }> {
  const res = await http(url, { method: 'GET', ...(headers ? { headers } : {}) });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep the text: it is logged as the raw response
  }
  const retry = Number(res.headers.get('retry-after'));
  return { status: res.status, body, ...(Number.isFinite(retry) && retry > 0 ? { retryAfterSec: retry } : {}) };
}

/** The numbers a platform gave, in its order. What it left out stays out: hidden is not zero. */
export const numbersOf = (given: [name: string, value: unknown][]): PostNumber[] =>
  given.flatMap(([name, value]) => (value !== undefined && value !== null && Number.isFinite(Number(value)) ? [{ name, count: Number(value) }] : []));

/** What people did with a post, together. Not for a platform whose rules forbid new numbers made from its own. */
export const together = (numbers: PostNumber[]) => (numbers.length ? numbers.reduce((sum, n) => sum + n.count, 0) : null);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** HTML as platforms render a post (Mastodon) to its plain text: paragraphs and breaks become new lines. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
}

/**
 * Same post text? Compared after Unicode normalisation with all whitespace runs
 * folded, because platforms re-render line breaks.
 */
export function sameText(a: string, b: string): boolean {
  const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
  return norm(a) === norm(b);
}

/** Upstream's handshake before a call that cannot be repeated: the provider says it is about to publish, and is asked again first. */
export const isArmed = (pendingData: unknown): boolean => {
  const d = (pendingData ?? {}) as { attempting?: boolean; confirmed?: boolean };
  return !!d.attempting && !!d.confirmed;
};

/** Platform clocks and ours differ a little; posts made up to this long before `since` still count. */
export const CLOCK_SKEW_MS = 2 * 60_000;
