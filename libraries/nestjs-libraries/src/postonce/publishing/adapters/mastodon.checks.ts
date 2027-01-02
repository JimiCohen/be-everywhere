import type { LookupResult, RankedPost, VerifyResult } from '../adapter';
import { classifyThrown, platformWords, type PublishFailure } from '../errors';
import { CLOCK_SKEW_MS, getJson, htmlToText, numbersOf, sameText, together, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';

/**
 * Mastodon. Reads go without the token on purpose: upstream connects with
 * write scopes only, and Mastodon refuses a token that lacks `read:statuses`
 * on these endpoints, while public statuses need no token at all.
 * Sources: docs.joinmastodon.org/methods/statuses, /methods/accounts, /api/guidelines.
 */

const PAGE = 40;

const REFUSED = [400, 403, 422];

const MENTION = /(?<![\p{L}\p{N}_/])@([\p{L}\p{N}_]+(?:[.-]+[\p{L}\p{N}_]+)*)(?:@([\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+))?/gu;

/** Mastodon shows `@name@server` as `@name`, in the capitals of that account. */
const shown = (text: string) => text.replace(MENTION, (_, name: string) => `@${name.toLowerCase()}`);

/** True when the accounts this post names are the ones written: a name at another server is another person. */
const sameNames = (text: string, { mentions = [] }: Status, home: string) => {
  const accounts = mentions.map((m) => m.acct.toLowerCase());
  const written = [...text.toLowerCase().matchAll(MENTION)].map(([, name, server]) => [name, server]);
  // an account of our own server is listed without it
  const isOne = ([name, server]: string[], account: string) => account === (server && server !== home ? `${name}@${server}` : name);
  return accounts.every((a) => written.some((w) => isOne(w, a))) && written.every((w) => !w[1] || accounts.some((a) => isOne(w, a)));
};

interface Status {
  id: string;
  url?: string | null;
  content?: string;
  /** the content warning: it stands before the text */
  spoiler_text?: string;
  created_at?: string;
  media_attachments?: { preview_url?: string | null }[];
  mentions?: { acct: string }[];
  favourites_count?: number;
  reblogs_count?: number;
  replies_count?: number;
}

/** The instance upstream's `mastodon` provider posts to. */
export const mastodonInstance = () => (process.env.MASTODON_URL || 'https://mastodon.social').replace(/\/$/, '');

export function mastodonChecks(http: Http, instance: () => string = mastodonInstance): PlatformChecks {
  /** docs.joinmastodon.org/methods/accounts and /entities/Status, read 2027-01-02. Newest first. */
  async function posts(account: AccountRef): Promise<RankedPost[]> {
    const { status, body } = await getJson(http, `${instance()}/api/v1/accounts/${encodeURIComponent(account.internalId)}/statuses?limit=${PAGE}&exclude_reblogs=true&exclude_replies=true`);
    if (status !== 200 || !Array.isArray(body)) throw new Error(`Mastodon did not list the posts (${status})`);
    return (body as Status[]).map((s) => {
      const numbers = numbersOf([['favourites', s.favourites_count], ['boosts', s.reblogs_count], ['replies', s.replies_count]]);
      return {
        id: s.id,
        text: [s.spoiler_text, htmlToText(s.content ?? '')].filter(Boolean).join('\n\n'),
        picture: s.media_attachments?.[0]?.preview_url ?? null,
        at: s.created_at ?? null,
        permalink: s.url ?? null,
        files: !!s.media_attachments?.length,
        numbers,
        rank: together(numbers),
      };
    });
  }

  return {
    platform: 'mastodon',
    displayName: 'Mastodon',
    mediaFormats: ['image', 'video'],
    recent: posts,
    best: { by: 'favourites, boosts and replies together', posts },
    // the files are sent and ready before; the last call makes the post
    publishes: () => true,

    refusalIsFinal: true,

    /** A refused token, or Mastodon's own words with one of these statuses: it made nothing. The rest is left to the lookup. */
    failure(err: unknown, called?: boolean): PublishFailure | null {
      const f = classifyThrown(err, 'Mastodon');
      if (f.reconnect) return f;
      const refused = REFUSED.includes(f.raw.httpStatus ?? 0) && !f.mayHavePosted && !!platformWords(err);
      return called && refused ? f : null;
    },

    async lookup({ account, text, since, files = [] }: CheckContext): Promise<LookupResult> {
      const res = await getJson(
        http,
        `${instance()}/api/v1/accounts/${encodeURIComponent(account.internalId)}/statuses?limit=${PAGE}&exclude_reblogs=true`,
      );
      const raw = { httpStatus: res.status, body: res.body, retryAfterSec: res.retryAfterSec };
      if (res.status !== 200 || !Array.isArray(res.body)) return { kind: 'not_found', certain: false, raw };
      const statuses = res.body as Status[];
      const after = since.getTime() - CLOCK_SKEW_MS;
      const time = (s: Status) => Date.parse(s.created_at ?? '');
      const same = statuses.filter((s) => time(s) >= after && sameText(shown(htmlToText(s.content ?? '')), shown(text)));
      const match = same.find((s) => (s.media_attachments ?? []).length === files.length && sameNames(text, s, new URL(instance()).host));
      // files without words: nothing tells two such posts apart
      if (match && !text.trim()) return { kind: 'not_found', certain: false, never: true, raw };
      if (match) return { kind: 'found', externalId: match.id, ...(match.url ? { permalink: match.url } : {}), raw };
      // newest first (API guidelines): certain when the page is the whole history or reaches back past `since`
      const oldest = statuses.length ? time(statuses[statuses.length - 1]) : NaN;
      // the same words with other files or names may be this post all the same, and how Mastodon shows a name is not ours to know: a person looks
      const certain = !same.length && !text.match(MENTION) && (statuses.length < PAGE || oldest < after);
      return { kind: 'not_found', certain, raw };
    },

    async verify(_ctx: CheckContext, id: string): Promise<VerifyResult> {
      const res = await getJson(http, `${instance()}/api/v1/statuses/${encodeURIComponent(id)}`);
      const raw = { httpStatus: res.status, body: res.body };
      const status = res.body as Status;
      if (res.status === 200 && status?.id === id && status.url) return { kind: 'live', permalink: status.url, raw };
      return { kind: 'pending', raw };
    },
  };
}
