import type { LookupResult, PublishAdapter, PublishRequest, PublishResult, VerifyResult } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import { classifyHttpFailure, classifyThrown, contentChanged } from '../errors';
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
  account(req: PublishRequest): Promise<AccountRef>;
  /** one call to the upstream provider's `post`, with `message` as the text; returns the platform's post ID and URL */
  post(req: PublishRequest, source: PublishSource, message: string): Promise<{ postId: string; releaseURL: string }>;
}

/** What a lookup or verification needs. `text` is the approved plain text. */
export interface CheckContext {
  account: AccountRef;
  text: string;
  since: Date;
}

export interface PlatformChecks {
  /** Postiz provider identifier */
  platform: string;
  displayName: string;
  leaseMs?: number;
  /** the text in the form the upstream provider expects, when it differs from plain text */
  message?(text: string): string;
  lookup(ctx: CheckContext): Promise<LookupResult>;
  verify(ctx: CheckContext, externalId: string): Promise<VerifyResult>;
}

export class UpstreamPublishAdapter implements PublishAdapter {
  readonly platform: string;
  readonly displayName: string;
  readonly leaseMs?: number;

  constructor(
    private readonly checks: PlatformChecks,
    private readonly gateway: UpstreamGateway,
  ) {
    this.platform = checks.platform;
    this.displayName = checks.displayName;
    this.leaseMs = checks.leaseMs;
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

    const message = this.checks.message ? this.checks.message(source.content) : source.content;
    let res: { postId: string; releaseURL: string };
    try {
      res = await this.gateway.post(req, source, message);
    } catch (e) {
      return { kind: 'failed', failure: classifyThrown(e, name) };
    }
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

  private async context(req: PublishRequest): Promise<CheckContext> {
    const [account, source] = await Promise.all([this.gateway.account(req), this.gateway.source(req)]);
    return { account, text: source.content, since: source.since };
  }

  async lookup(req: PublishRequest): Promise<LookupResult> {
    return this.checks.lookup(await this.context(req));
  }

  async verify(req: PublishRequest & { externalId: string }): Promise<VerifyResult> {
    return this.checks.verify(await this.context(req), req.externalId);
  }
}

// ---------- helpers shared by the platform checks ----------

/** The subset of `fetch` the checks use, so tests can answer with recorded fixtures. */
export type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string> },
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
