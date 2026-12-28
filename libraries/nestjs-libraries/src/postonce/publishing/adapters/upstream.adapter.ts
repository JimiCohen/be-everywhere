import type { ChannelRef, LookupResult, PostingOptions, PostingScreen, PublishAdapter, PublishRequest, PublishResult, VerifyResult } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import { classifyHttpFailure, classifyThrown, contentChanged, type PublishFailure } from '../errors';
import type { FormatId } from '../../profiles/profile.schema';
import type { Issue, MediaInfo } from '../../validators/types';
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
}

/** What a lookup or verification needs. `text` is the approved plain text, `settings` the stored provider settings. */
export interface CheckContext {
  account: AccountRef;
  text: string;
  since: Date;
  settings?: Record<string, unknown>;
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
  /** why a post with these settings must not be sent, checked right before the call */
  refuse?(settings: Record<string, unknown>): Pick<PublishFailure, 'reason' | 'userHint'> | null;
  /** the platform's own reading of an error its provider threw; null leaves it to `classifyThrown` */
  failure?(err: unknown): PublishFailure | null;
  /** the choices the platform wants from the person before every post (D-183) */
  posting?: {
    ruleId: string;
    options(account: AccountRef): Promise<PostingOptions>;
    check(options: Record<string, unknown>, choices: Record<string, unknown>, media: MediaInfo[]): { settings: Record<string, unknown>; issues: Issue[] };
  };
  lookup(ctx: CheckContext): Promise<LookupResult>;
  verify(ctx: CheckContext, externalId: string): Promise<VerifyResult>;
}

export class UpstreamPublishAdapter implements PublishAdapter {
  readonly platform: string;
  readonly displayName: string;
  readonly leaseMs?: number;
  readonly mediaFormats?: readonly FormatId[];
  readonly posting?: PostingScreen;

  constructor(
    private readonly checks: PlatformChecks,
    private readonly gateway: UpstreamGateway,
  ) {
    this.platform = checks.platform;
    this.displayName = checks.displayName;
    this.leaseMs = checks.leaseMs;
    this.mediaFormats = checks.mediaFormats;
    const { posting } = checks;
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
  private async withAccount<T>(channel: ChannelRef, use: (account: AccountRef) => Promise<T>): Promise<T> {
    const account = await this.gateway.account(channel);
    try {
      return await use(account);
    } catch (e) {
      const renewed = e instanceof TokenRejected ? await this.gateway.renew(channel) : null;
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

  async publish(req: PublishRequest): Promise<PublishResult> {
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
      res = await this.gateway.post(req, source, message, !!this.checks.receipt);
    } catch (e) {
      return { kind: 'failed', failure: this.checks.failure?.(e) ?? classifyThrown(e, name) };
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

  private async check<T>(req: PublishRequest, run: (ctx: CheckContext) => Promise<T>): Promise<T> {
    const source = await this.gateway.source(req);
    return this.withAccount(req, (account) =>
      run({ account, text: source.content, since: source.since, settings: settingsOf(source), ...(req.externalId ? { externalId: req.externalId } : {}) }),
    );
  }

  async lookup(req: PublishRequest): Promise<LookupResult> {
    return this.check(req, (ctx) => this.checks.lookup(ctx));
  }

  async verify(req: PublishRequest & { externalId: string }): Promise<VerifyResult> {
    return this.check(req, (ctx) => this.checks.verify(ctx, req.externalId));
  }
}

function settingsOf(source: PublishSource): Record<string, unknown> {
  try {
    return JSON.parse(source.settings || '{}') ?? {};
  } catch {
    return {};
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

const URL_RE = /https?:\/\/\S+/gi;

/**
 * Same post text? Compared after Unicode normalisation with all whitespace runs
 * folded, because platforms re-render line breaks. `ignoreUrls` treats every
 * link as equal, for platforms that rewrite links (X wraps them in t.co).
 */
export function sameText(a: string, b: string, opts: { ignoreUrls?: boolean } = {}): boolean {
  const norm = (s: string) => {
    let t = s.normalize('NFC');
    if (opts.ignoreUrls) t = t.replace(URL_RE, 'URL');
    return t.replace(/\s+/g, ' ').trim();
  };
  return norm(a) === norm(b);
}

/** Platform clocks and ours differ a little; posts made up to this long before `since` still count. */
export const CLOCK_SKEW_MS = 2 * 60_000;
