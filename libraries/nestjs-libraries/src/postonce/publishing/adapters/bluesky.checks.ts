import type { LookupResult, RankedPost, VerifyResult } from '../adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { classifyThrown, type PublishFailure } from '../errors';
import { CLOCK_SKEW_MS, getJson, isArmed, numbersOf, sameText, together, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';

/**
 * Bluesky (AT Protocol). Lookup reads the account's own repository on its PDS
 * (`com.atproto.repo.listRecords`, no login needed); verification reads the
 * post from the public AppView (`app.bsky.feed.getPosts`, no login needed).
 * Sources: bsky.network/docs/api-directory, endpoints.bsky.app, atproto.com/specs/did.
 */

const PUBLIC_APPVIEW = 'https://public.api.bsky.app';
const PLC_DIRECTORY = 'https://plc.directory';
const PAGE = 100;

interface PostRecord {
  uri: string;
  value?: { text?: string; createdAt?: string; embed?: { images?: unknown[]; video?: unknown } };
}

interface Pictures {
  images?: { thumb?: string }[];
  thumbnail?: string;
  playlist?: string;
  external?: { uri?: string; thumb?: string };
}
interface Written {
  text?: string;
  createdAt?: string;
  facets?: { index?: { byteStart?: number; byteEnd?: number }; features?: { uri?: string }[] }[];
}
interface FeedItem {
  post: { uri: string; record?: Written; embed?: Pictures & { media?: Pictures }; likeCount?: number; repostCount?: number; replyCount?: number; quoteCount?: number };
  /** why it is in the list when the account did not write it there: a repost */
  reason?: unknown;
}

/** how many files a post has: pictures, or one video */
const filesIn = ({ value }: PostRecord) => value?.embed?.images?.length ?? (value?.embed?.video ? 1 : 0);

/** The words with whole links: Bluesky shows a link short and keeps its address apart, by its place in bytes, or on a card. */
function wordsOf({ text = '', facets = [] }: Written, card?: string) {
  let bytes = Buffer.from(text);
  const links = facets.flatMap(({ index: { byteStart: from, byteEnd: to } = {}, features }) => {
    const uri = features?.find((f) => f.uri)?.uri;
    return uri && from !== undefined && to !== undefined ? [{ uri, from, to }] : [];
  });
  // from the end, so that the places before stay right
  for (const { uri, from, to } of links.sort((a, b) => b.from - a.from)) {
    const shown = bytes.subarray(from, to).toString();
    const whole = uri.includes(shown.replace(/(\.\.\.|…)$/, '')) ? uri : `${shown} (${uri})`;
    bytes = Buffer.concat([bytes.subarray(0, from), Buffer.from(whole), bytes.subarray(to)]);
  }
  const words = bytes.toString();
  return card && !words.includes(card) ? [words, card].filter(Boolean).join('\n\n') : words;
}

export const blueskyPermalink = (did: string, uri: string) => `https://bsky.app/profile/${did}/post/${uri.split('/').pop()}`;

/** The PDS host from the DID document: did:plc through plc.directory, did:web from the domain. */
export async function resolvePds(http: Http, did: string): Promise<string | null> {
  const url = did.startsWith('did:plc:')
    ? `${PLC_DIRECTORY}/${encodeURIComponent(did)}`
    : did.startsWith('did:web:')
      ? `https://${did.slice('did:web:'.length)}/.well-known/did.json`
      : null;
  if (!url) return null;
  const res = await getJson(http, url);
  if (res.status !== 200) return null;
  const services = (res.body as { service?: { id?: string; type?: string; serviceEndpoint?: string }[] })?.service ?? [];
  const pds = services.find((s) => (s.id === '#atproto_pds' || s.id?.endsWith('#atproto_pds')) && s.type === 'AtprotoPersonalDataServer');
  return pds?.serviceEndpoint?.replace(/\/$/, '') ?? null;
}

export function blueskyChecks(http: Http): PlatformChecks {
  /** app.bsky.feed.getAuthorFeed, "does not require auth", at most 100 (the lexicon in @atproto/api 0.15.27, read 2027-01-02) */
  async function posts({ internalId: did }: AccountRef): Promise<RankedPost[]> {
    const { status, body } = await getJson(http, `${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(did)}&filter=posts_no_replies&limit=${PAGE}`);
    const feed = (body as { feed?: FeedItem[] } | null)?.feed;
    if (status !== 200 || !Array.isArray(feed)) throw new Error(`Bluesky did not list the posts (${status})`);
    return feed
      .filter((f) => !f.reason)
      .map(({ post }) => {
        const shown = post.embed?.media ?? post.embed;
        const numbers = numbersOf([['likes', post.likeCount], ['reposts', post.repostCount], ['replies', post.replyCount], ['quotes', post.quoteCount]]);
        return {
          id: post.uri,
          text: wordsOf(post.record ?? {}, shown?.external?.uri),
          picture: shown?.images?.[0]?.thumb ?? shown?.thumbnail ?? shown?.external?.thumb ?? null,
          at: post.record?.createdAt ?? null,
          permalink: blueskyPermalink(did, post.uri),
          files: !!shown?.images?.length || !!shown?.playlist,
          numbers,
          rank: together(numbers),
        };
      });
  }

  return {
    platform: 'bluesky',
    displayName: 'Bluesky',
    mediaFormats: ['image', 'video'],
    recent: posts,
    best: { by: 'likes, reposts, replies and quotes together', posts },
    publishes: (pendingData) => isArmed(pendingData),

    refusalIsFinal: true,

    /**
     * A refused login or Bluesky's own words: it made nothing. The rest is left to the lookup. Its library gives an
     * answer that is not Bluesky's JSON the name of the error as its message, so that is no refusal. A post that could
     * not be prepared was never sent: it is tried again when the line or a server was down, and ends when the file or
     * the text is the trouble.
     */
    failure(err: unknown, called?: boolean): PublishFailure | null {
      const f = classifyThrown(err, 'Bluesky');
      if (f.reconnect || !called) return f.reconnect ? f : null;
      const said = (f.raw.body as { platform?: { error?: string; message?: string; status?: number; code?: string; prepared?: boolean } } | undefined)?.platform;
      if (said?.prepared === false) {
        const status = Number(said.status ?? 0);
        // Bluesky's library says 1 when no answer came
        const down = status === 1 || status === 408 || status === 429 || status >= 500 || (!status && !!said.code);
        return { ...f, mayHavePosted: false, ...(down ? { class: 'transient', userHint: `Nothing was posted. ${BRAND.name} tries again shortly.` } : {}) };
      }
      return f.class === 'permanent' && !f.mayHavePosted && !!said?.message && said.message !== said.error ? f : null;
    },

    async lookup({ account, text, since, files = [] }: CheckContext): Promise<LookupResult> {
      const did = account.internalId;
      const pds = await resolvePds(http, did);
      if (!pds) return { kind: 'not_found', certain: false, raw: { code: 'pds_not_resolved' } };
      const res = await getJson(
        http,
        `${pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}&collection=app.bsky.feed.post&limit=${PAGE}`,
      );
      const raw = { httpStatus: res.status, body: res.body, retryAfterSec: res.retryAfterSec };
      if (res.status !== 200) return { kind: 'not_found', certain: false, raw };
      const body = res.body as { records?: PostRecord[]; cursor?: string };
      const records = body.records ?? [];
      const time = (r: PostRecord) => Date.parse(r.value?.createdAt ?? '');
      const after = since.getTime() - CLOCK_SKEW_MS;
      const same = records.filter((r) => time(r) >= after && sameText(r.value?.text ?? '', text));
      const match = same.find((r) => filesIn(r) === files.length);
      // files without words: nothing tells two such posts apart
      if (match && !text.trim()) return { kind: 'not_found', certain: false, never: true, raw };
      if (match) return { kind: 'found', externalId: match.uri, permalink: blueskyPermalink(did, match.uri), raw };
      // Absence is certain only if this page holds every post made since `since`: the whole repository
      // (no cursor), or a newest-first page that reaches back past `since`. The docs do not state the order, so it is checked.
      const times = records.map(time);
      const newestFirst = times.every((t, i) => i === 0 || t <= times[i - 1]);
      // The same words with other files may be this post all the same: a person looks.
      const certain = !same.length && (!body.cursor || (newestFirst && times.length > 0 && times[times.length - 1] < after));
      return { kind: 'not_found', certain, raw };
    },

    async verify({ account }: CheckContext, uri: string): Promise<VerifyResult> {
      const res = await getJson(http, `${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(uri)}`);
      const raw = { httpStatus: res.status, body: res.body };
      const posts = (res.body as { posts?: { uri: string }[] })?.posts ?? [];
      if (res.status === 200 && posts.some((p) => p.uri === uri)) {
        return { kind: 'live', permalink: blueskyPermalink(account.internalId, uri), raw };
      }
      return { kind: 'pending', raw };
    },
  };
}
