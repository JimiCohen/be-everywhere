import type { LookupResult, VerifyResult } from '../adapter';
import { CLOCK_SKEW_MS, getJson, htmlToText, sameText, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';

/**
 * Mastodon. Reads go without the token on purpose: upstream connects with
 * write scopes only, and Mastodon refuses a token that lacks `read:statuses`
 * on these endpoints, while public statuses need no token at all.
 * Sources: docs.joinmastodon.org/methods/statuses, /methods/accounts, /api/guidelines.
 */

const PAGE = 40;

interface Status {
  id: string;
  url?: string | null;
  content?: string;
  created_at?: string;
}

/** The instance upstream's `mastodon` provider posts to. */
export const mastodonInstance = () => (process.env.MASTODON_URL || 'https://mastodon.social').replace(/\/$/, '');

export function mastodonChecks(http: Http, instance: () => string = mastodonInstance): PlatformChecks {
  return {
    platform: 'mastodon',
    displayName: 'Mastodon',

    async lookup({ account, text, since }: CheckContext): Promise<LookupResult> {
      const res = await getJson(
        http,
        `${instance()}/api/v1/accounts/${encodeURIComponent(account.internalId)}/statuses?limit=${PAGE}&exclude_reblogs=true`,
      );
      const raw = { httpStatus: res.status, body: res.body, retryAfterSec: res.retryAfterSec };
      if (res.status !== 200 || !Array.isArray(res.body)) return { kind: 'not_found', certain: false, raw };
      const statuses = res.body as Status[];
      const after = since.getTime() - CLOCK_SKEW_MS;
      const time = (s: Status) => Date.parse(s.created_at ?? '');
      const match = statuses.find((s) => time(s) >= after && sameText(htmlToText(s.content ?? ''), text));
      if (match) return { kind: 'found', externalId: match.id, ...(match.url ? { permalink: match.url } : {}), raw };
      // newest first (API guidelines): certain when the page is the whole history or reaches back past `since`
      const oldest = statuses.length ? time(statuses[statuses.length - 1]) : NaN;
      const certain = statuses.length < PAGE || oldest < after;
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
