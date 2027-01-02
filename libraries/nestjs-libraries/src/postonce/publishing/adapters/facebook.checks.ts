import type { LookupResult, OwnPost, RankedPost, VerifyResult } from '../adapter';
import { classifyHttpFailure, classifyThrown, type PublishFailure, type RawResponse } from '../errors';
import { GRAPH, RANKED, SHOWN, answerOf, errorOf, findListed, readMeta, timeOf } from './meta';
import { SETTLE_SEC, numbersOf, sameText, together, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * A Facebook Page (docs read 2026-12-30, listed in the profile). Pictures are uploaded unpublished, and then one call
 * makes the post; a video is one call. Facebook has no receipt to ask after, so an unclear answer to that call is
 * settled by looking for the post among those the Page published. Reels are not in that list, so there a person looks.
 */

const NAME = 'Facebook';
const LIST = 100;
/** The provider's name for the call that uploads a picture nobody sees yet. */
const UPLOAD = 'upload images slides';
/** Meta's answers that mean "later": its own trouble (1, 2) and rate limits. */
const TRY_AGAIN = [1, 2, 4, 17, 32, 341, 613, 80001];
/** Blocked as abuse, and "the same as the last post": the second can mean that the post is already there. */
const LOOK_FIRST = [368, 506];

interface PagePost {
  id: string;
  message?: string;
  created_time?: string;
  permalink_url?: string;
  full_picture?: string;
  reactions?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
  shares?: { count?: number };
}
interface Video {
  permalink_url?: string;
  status?: { video_status?: string; processing_phase?: { error?: { message?: string } } };
}

/** Facebook gives the address of a video without its own name in front. */
const address = (url: string) => new URL(url, 'https://www.facebook.com').href;

const shown = (p: PagePost): OwnPost => ({ id: p.id, text: p.message ?? '', picture: p.full_picture ?? null, at: timeOf(p.created_time), permalink: p.permalink_url ? address(p.permalink_url) : null });

export function facebookChecks(http: Http): PlatformChecks {
  const read = (account: AccountRef, path: string) => readMeta(http, NAME, `${GRAPH}/${path}`, account.token);

  async function lookup(ctx: CheckContext): Promise<LookupResult> {
    // a post with the same words in that list would be another post
    if (ctx.files?.some((path) => hasExtension(path, 'mp4'))) return { kind: 'not_found', certain: false, never: true, raw: { code: 'videos_not_listed' } };
    const { status, body, more, raw } = await read(ctx.account, `${ctx.account.internalId}/published_posts?fields=id,message,created_time,permalink_url&limit=${LIST}`);
    const posts = (body as { data?: PagePost[] } | null)?.data;
    if (status !== 200 || !Array.isArray(posts)) return { kind: 'not_found', certain: false, raw };
    const listed = posts.map((p) => ({ id: p.id, permalink: p.permalink_url, time: Date.parse(p.created_time ?? ''), same: sameText(p.message ?? '', ctx.text) }));
    return findListed(listed, !more, ctx, raw);
  }

  /** developers.facebook.com/docs/graph-api/reference/page/feed, read 2026-12-30. Reels are not in this list. */
  const recent = async (account: AccountRef): Promise<OwnPost[]> => (await listed(account, SHOWN)).map(shown);

  /**
   * The same with reactions, comments and shares (developers.facebook.com/docs/graph-api/reference/page-post, read
   * 2027-01-02). The page names the edges and their `total_count`, not this way to ask for them within a list, so the
   * first real read has to confirm it. That is why the plain list does not ask for them.
   */
  async function posts(account: AccountRef): Promise<RankedPost[]> {
    const found = await listed(account, RANKED, ',reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares');
    return found.map((p) => {
      const numbers = numbersOf([['reactions', p.reactions?.summary?.total_count], ['comments', p.comments?.summary?.total_count], ['shares', p.shares?.count]]);
      // a link has a picture too: Facebook does not say here which of them are files
      return { ...shown(p), files: !!p.full_picture, numbers, rank: together(numbers) };
    });
  }

  async function listed(account: AccountRef, limit: number, more = ''): Promise<PagePost[]> {
    const { status, body } = await read(account, `${account.internalId}/published_posts?fields=id,message,created_time,permalink_url,full_picture${more}&limit=${limit}`);
    const posts = (body as { data?: PagePost[] } | null)?.data;
    if (status !== 200 || !Array.isArray(posts)) throw new Error(`Facebook did not list the posts (${status})`);
    return posts;
  }

  return {
    platform: 'facebook',
    displayName: NAME,
    mediaFormats: ['image', 'carousel', 'video'],
    recent,
    best: { by: 'reactions, comments and shares together', posts },

    failure(err: unknown): PublishFailure | null {
      const f = classifyThrown(err, NAME);
      const { answered, call, body } = answerOf(err);
      const e = errorOf(body);
      const raw: RawResponse = body ? { ...f.raw, body } : f.raw;
      // only the call that publishes carries its status: after a 5xx the post can be there, whatever the code says
      if ((raw.httpStatus ?? 0) >= 500) return { ...f, retryAfterSec: SETTLE_SEC, raw };
      if (e?.code === 190) return f.reconnect ? { ...f, raw } : classifyHttpFailure({ ...raw, httpStatus: 401 }, NAME);
      const sent = call !== UPLOAD;
      if (answered && (!e || e.is_transient || TRY_AGAIN.includes(e.code ?? 0))) {
        return {
          class: 'transient',
          mayHavePosted: sent,
          reconnect: false,
          reason: `${NAME} had a problem on its side.`,
          userHint: sent ? `${BRAND.name} checks whether ${NAME} got the post before it tries again.` : `Nothing was posted. ${BRAND.name} tries again shortly.`,
          ...(sent ? { retryAfterSec: SETTLE_SEC } : {}),
          raw,
        };
      }
      if (sent && LOOK_FIRST.includes(e?.code ?? 0)) return { ...f, mayHavePosted: true, raw };
      return f.mayHavePosted ? { ...f, retryAfterSec: Math.max(f.retryAfterSec ?? 0, SETTLE_SEC) } : null;
    },

    lookup,

    async verify({ account }: CheckContext, id: string): Promise<VerifyResult> {
      // a post is "page_post"; a video has a number of its own, and is there only when Facebook has finished it
      const post = id.includes('_');
      const { status, body, raw } = await read(account, `${encodeURIComponent(id)}?fields=id,permalink_url${post ? '' : ',status'}`);
      const found = body as Video | null;
      const state = found?.status?.video_status;
      if (status === 200 && found?.permalink_url && (post || state === 'ready')) return { kind: 'live', permalink: address(found.permalink_url), raw };
      if (state === 'error' || state === 'upload_failed' || state === 'expired') {
        const said = found?.status?.processing_phase?.error?.message;
        return {
          kind: 'failed',
          failure: {
            class: 'permanent',
            mayHavePosted: false,
            reconnect: false,
            reason: `${NAME} could not finish this video.${said ? ` ${NAME} answered: "${said}"` : ''}`,
            userHint: 'Check the video, then write the post again in Schedule with another version of it.',
            raw,
          },
        };
      }
      return { kind: 'pending', raw };
    },
  };
}
