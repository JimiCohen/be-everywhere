import type { LookupResult } from '../adapter';
import type { RawResponse } from '../errors';
import { CLOCK_SKEW_MS, TokenRejected, getJson, type CheckContext, type Http } from './upstream.adapter';

/** What Instagram, Facebook Pages and Threads have in common: the shape of Meta's errors, and how a list of posts is read. */

/** The version the upstream providers call; tests keep the two the same. */
export const GRAPH = 'https://graph.facebook.com/v25.0';

export interface MetaError {
  message?: string;
  code?: number;
  error_subcode?: number;
  is_transient?: boolean;
}
export const errorOf = (body: unknown): MetaError | undefined => (body as { error?: MetaError } | null)?.error;

/**
 * What the platform answered to a call its provider made, and which call that was. `answered` also covers an answer
 * without any words (a gateway's 502): only a refused token may come without them and still be taken at its word.
 */
export function answerOf(err: unknown): { answered: boolean; call?: string; body: unknown } {
  const { type, details } = (err ?? {}) as { type?: string; details?: { json?: string; identifier?: string }[] };
  const [detail] = details ?? [];
  let body: unknown = null;
  try {
    body = JSON.parse(detail?.json ?? '');
  } catch {
    // not Meta's own answer: a gateway in front of it, or none at all
  }
  return { answered: !!detail && (type === 'bad_body' || !!detail.json), call: detail?.identifier, body };
}

export async function readMeta(http: Http, name: string, url: string, token: string) {
  const res = await getJson(http, url, { Authorization: `Bearer ${token}` });
  if (errorOf(res.body)?.code === 190) throw new TokenRejected(`${name} rejected the access token`);
  // the address of the next page has the token in it
  const { paging, ...rest } = (res.body ?? {}) as { paging?: { next?: string } };
  const body: unknown = paging ? rest : res.body;
  return { status: res.status, body, more: !!paging?.next, raw: { httpStatus: res.status, body, retryAfterSec: res.retryAfterSec } as RawResponse };
}

export interface ListedPost {
  id: string;
  permalink?: string;
  time: number;
  /** the words are those of the post that is looked for */
  same: boolean;
}

/**
 * Looks for a post in one page of an account's posts. Meta does not say in which order it lists them, so "not there"
 * is certain only when the page is everything there is, or is newest first and reaches back past the scheduling.
 */
export function findListed(posts: ListedPost[], whole: boolean, { text, since }: CheckContext, raw: RawResponse): LookupResult {
  const after = since.getTime() - CLOCK_SKEW_MS;
  const match = posts.find((p) => p.time >= after && p.same);
  // a post without words looks like any other one without words
  if (match && !text.trim()) return { kind: 'not_found', certain: false, raw };
  if (match) return { kind: 'found', externalId: match.id, ...(match.permalink ? { permalink: match.permalink } : {}), raw };
  const newestFirst = posts.every((p, i) => !i || p.time <= posts[i - 1].time);
  return { kind: 'not_found', certain: whole || (newestFirst && posts[posts.length - 1]?.time < after), raw };
}

