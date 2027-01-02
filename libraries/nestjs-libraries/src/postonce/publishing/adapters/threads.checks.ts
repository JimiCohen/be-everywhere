import { NumbersNotAllowed, type LookupResult, type OwnPost, type PostingOptions, type RankedPost, type VerifyResult } from '../adapter';
import { classifyHttpFailure, classifyThrown, type PublishFailure, type RawResponse } from '../errors';
import type { Issue } from '../../validators/types';
import { SHOWN, afterServerError, answerOf, errorOf, findListed, readMeta, timeOf } from './meta';
import { numbersOf, sameText, together, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Threads (docs read 2026-12-30, listed in the profile). A post is made in steps, as on Instagram: a container nobody
 * sees, a wait, then one publish call. Publishing the same container again gives the post that is there.
 */

const NAME = 'Threads';
const API = 'https://graph.threads.net/v1.0';
const RULE = 'TH-7';
const LIST = 50;
/** Meta's answers that mean "later": its own trouble (1, 2), rate limits, and a container it cannot find yet. */
const TRY_AGAIN = { codes: [1, 2, 4, 17, 32, 613], subcodes: [4279009] };
/** The connection was made without the permission that was asked for. */
const NOT_ALLOWED = [10, 200];
/** "Action is blocked": it can share a code with the rate limit, and trying again makes it worse. */
const BLOCKED = 2207051;

interface Thread {
  id: string;
  text?: string;
  topic_tag?: string;
  permalink?: string;
  timestamp?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
}

/** Threads takes the first hashtag as the topic and gives it apart, "without the hash sign". Whether the word stays in the text is not said, so both count. */
function sameWords(thread: Thread, text: string): boolean {
  const words = thread.text ?? '';
  if (sameText(words, text)) return true;
  if (!thread.topic_tag) return false;
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  return ['', thread.topic_tag].some((left) => sameText(flat(words), flat(text.replace(`#${thread.topic_tag}`, left))));
}

/** On once the Meta app has `threads_manage_insights`: asked for too early, Meta may refuse the whole sign-in. */
export const threadsNumbers = () => process.env.POSTONCE_THREADS_INSIGHTS === 'true';

export function threadsChecks(http: Http): PlatformChecks {
  const read = (account: AccountRef, path: string) => readMeta(http, NAME, `${API}/${path}`, account.token);

  async function options(account: AccountRef): Promise<PostingOptions> {
    const [me, quota] = await Promise.all([
      read(account, `${account.internalId}?fields=username`),
      read(account, `${account.internalId}/threads_publishing_limit?fields=quota_usage,config`),
    ]);
    const username = (me.body as { username?: string } | null)?.username;
    if (!username) throw new Error('Threads did not give the account');
    const [q] = (quota.body as { data?: { quota_usage?: number; config?: { quota_total?: number } }[] } | null)?.data ?? [];
    return { available: true, options: { username, used: q?.quota_usage ?? null, limit: q?.config?.quota_total ?? null } };
  }

  /** developers.facebook.com/documentation/threads/retrieve-and-discover-posts/retrieve-posts, read 2026-12-30 */
  async function recent(account: AccountRef): Promise<OwnPost[]> {
    const { status, body } = await read(account, `${account.internalId}/threads?fields=id,text,permalink,timestamp,media_type,media_url,thumbnail_url&limit=${SHOWN}`);
    const threads = (body as { data?: Thread[] } | null)?.data;
    if (status !== 200 || !Array.isArray(threads)) throw new Error(`Threads did not list the posts (${status})`);
    return threads
      .filter((t) => t.media_type !== 'REPOST_FACADE')
      .map((t) => ({
        id: t.id,
        text: t.text ?? '',
        picture: t.thumbnail_url ?? (t.media_type === 'IMAGE' ? t.media_url : undefined) ?? null,
        at: timeOf(t.timestamp),
        permalink: t.permalink ?? null,
      }));
  }

  /**
   * developers.facebook.com/docs/threads/insights, read 2027-01-02: one question per post, with `threads_manage_insights`.
   * An account connected before we asked for that has to be connected again; the plain list works without it.
   */
  async function posts(account: AccountRef): Promise<RankedPost[]> {
    const ranked = await Promise.all(
      (await recent(account)).map(async (post) => {
        const { status, body } = await read(account, `${post.id}/insights?metric=views,likes,replies,reposts,quotes`);
        if (NOT_ALLOWED.includes(errorOf(body)?.code ?? 0)) {
          throw new NumbersNotAllowed(`${NAME} does not let this connection read numbers`);
        }
        const given = (body as { data?: { name: string; values?: { value?: number }[] }[] } | null)?.data;
        const answered = status === 200 && Array.isArray(given);
        const numbers = numbersOf(answered ? given.map((d) => [d.name, d.values?.[0]?.value]) : []);
        // everything Threads lists with a picture is a file of the post
        return { ...post, files: !!post.picture, numbers, rank: together(numbers.filter((n) => n.name !== 'views')), ...(answered ? {} : { unread: true }) };
      }),
    );
    // no number for any post is trouble at Threads, not an account nobody looks at
    if (ranked.length && !ranked.some((p) => p.numbers.length)) throw new Error('Threads gave no numbers');
    return ranked;
  }

  async function lookup(ctx: CheckContext): Promise<LookupResult> {
    const { status, body, more, raw } = await read(ctx.account, `${ctx.account.internalId}/threads?fields=id,text,topic_tag,permalink,timestamp&limit=${LIST}`);
    const threads = (body as { data?: Thread[] } | null)?.data;
    if (status !== 200 || !Array.isArray(threads)) return { kind: 'not_found', certain: false, raw };
    const listed = threads.map((t) => ({ id: t.id, permalink: t.permalink, time: Date.parse(t.timestamp ?? ''), same: sameWords(t, ctx.text) }));
    return findListed(listed, !more && threads.length < LIST, ctx, raw);
  }

  return {
    platform: 'threads',
    displayName: NAME,
    mediaFormats: ['image', 'carousel', 'video'],
    // the first step after the pictures of a carousel only makes the carousel itself
    publishes: (pendingData) => (pendingData as { step?: string } | null)?.step !== 'children',

    posting: {
      ruleId: RULE,
      options,
      check(o) {
        const full = typeof o.used === 'number' && typeof o.limit === 'number' && o.used >= o.limit;
        const issues: Issue[] = full
          ? [{ ruleId: RULE, severity: 'warn', message: `This account has used all ${o.limit} posts Threads allows through apps in 24 hours. Pick a time when some of them are more than a day old.` }]
          : [];
        return { settings: {}, issues };
      },
    },

    recent,
    ...(threadsNumbers() ? { best: { by: 'likes, replies, reposts and quotes together', posts } } : {}),

    failure(err: unknown): PublishFailure | null {
      const unsure = afterServerError(err, NAME, BLOCKED);
      if (unsure) return unsure;
      const f = classifyThrown(err, NAME);
      const { answered, body } = answerOf(err);
      const e = errorOf(body);
      const raw: RawResponse = body ? { ...f.raw, body } : f.raw;
      if (e?.code === 190) return f.reconnect ? { ...f, raw } : classifyHttpFailure({ ...raw, httpStatus: 401 }, NAME);
      if (e?.error_subcode === BLOCKED) return null;
      // a container that failed is answered with its status, not with an error
      const unanswered = answered && !e && !(body as { status?: string } | null)?.status;
      if (unanswered || e?.is_transient || TRY_AGAIN.codes.includes(e?.code ?? 0) || TRY_AGAIN.subcodes.includes(e?.error_subcode ?? 0)) {
        return { class: 'transient', mayHavePosted: true, reconnect: false, reason: `${NAME} had a problem on its side.`, userHint: `${BRAND.name} checks whether ${NAME} got the post before it tries again.`, raw };
      }
      return null;
    },

    lookup,

    async verify(ctx: CheckContext, id: string): Promise<VerifyResult> {
      const { status, body, raw } = await read(ctx.account, `${encodeURIComponent(id)}?fields=id,permalink`);
      const permalink = (body as Thread | null)?.permalink;
      if (status === 200 && permalink) return { kind: 'live', permalink, raw };
      // when the answer to the publish call was lost, the ID on file is the container's, which has no link
      const found = await lookup(ctx);
      return found.kind === 'found' && found.permalink ? { kind: 'live', permalink: found.permalink, raw: found.raw } : { kind: 'pending', raw };
    },
  };
}
