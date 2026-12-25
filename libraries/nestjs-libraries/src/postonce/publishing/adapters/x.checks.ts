import type { LookupResult, VerifyResult } from '../adapter';
import { CLOCK_SKEW_MS, sameText, type AccountRef, type CheckContext, type PlatformChecks } from './upstream.adapter';

/**
 * X API v2. Lookup reads the account's own posts since the target was
 * scheduled (GET /2/users/:id/tweets with start_time), verification reads the
 * post by ID (GET /2/tweets/:id). Both are paid reads (profile pricingUsd.read),
 * so each is one bounded request. X wraps links in t.co, so links are compared
 * as equal. Sources: docs.x.com/x-api/users/get-posts, /posts/get-post-by-id.
 */

/** Signed reads with the account's own token (OAuth 2 bearer or OAuth 1.0a, as upstream stores it). */
export interface XReader {
  /** posts by the account since `startTime`, replies and reposts excluded, at most `max` */
  timeline(account: AccountRef, startTime: Date, max: number): Promise<{ status: number; body: unknown }>;
  tweet(account: AccountRef, id: string): Promise<{ status: number; body: unknown }>;
}

const PAGE = 20;

export const xPermalink = (account: AccountRef, id: string) =>
  account.profile ? `https://x.com/${account.profile}/status/${id}` : `https://x.com/i/web/status/${id}`;

/**
 * Upstream's X provider takes HTML (its editor is "html") and flattens it with
 * stripHtmlValidation; plain text that looks like a tag would be rewritten. One
 * escaped paragraph per line flattens back to exactly the approved text (AR-0.2).
 */
export const xMessage = (text: string) =>
  text
    .split('\n')
    .map((line) => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
    .join('');

export function xChecks(reader: XReader): PlatformChecks {
  return {
    platform: 'x',
    displayName: 'X',
    message: xMessage,

    async lookup({ account, text, since }: CheckContext): Promise<LookupResult> {
      const res = await reader.timeline(account, new Date(since.getTime() - CLOCK_SKEW_MS), PAGE);
      const raw = { httpStatus: res.status, body: res.body };
      if (res.status !== 200) return { kind: 'not_found', certain: false, raw };
      const body = res.body as { data?: { id: string; text?: string }[]; meta?: { next_token?: string } };
      const match = (body.data ?? []).find((t) => sameText(decode(t.text ?? ''), text, { ignoreUrls: true }));
      if (match) return { kind: 'found', externalId: match.id, permalink: xPermalink(account, match.id), raw };
      // start_time bounds the list to posts made since the target was scheduled: no next page means it is complete
      return { kind: 'not_found', certain: !body.meta?.next_token, raw };
    },

    async verify({ account }: CheckContext, id: string): Promise<VerifyResult> {
      const res = await reader.tweet(account, id);
      const raw = { httpStatus: res.status, body: res.body };
      const data = (res.body as { data?: { id?: string } })?.data;
      if (res.status === 200 && data?.id === id) return { kind: 'live', permalink: xPermalink(account, id), raw };
      return { kind: 'pending', raw };
    },
  };
}

/** X returns post text with &amp; &lt; &gt; escaped. */
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
