import type { CollaboratorStatus, LookupResult, OwnPost, PostingOptions, RankedPost, VerifyResult } from '../adapter';
import { classifyHttpFailure, classifyThrown, type PublishFailure, type RawResponse } from '../errors';
import { getProfile } from '../../profiles';
import { collaboratorNames, collaboratorProblem } from '../../composer/collaborators';
import type { Issue } from '../../validators/types';
import { GRAPH, RANKED, SHOWN, afterServerError, answerOf, errorOf, readMeta, timeOf } from './meta';
import { CLOCK_SKEW_MS, numbersOf, sameText, together, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Instagram through the API with Facebook Login (docs read 2026-12-30, listed in the profile). That login and not
 * Instagram Login, because Meta offers collaborators only there.
 *
 * A post is made in steps: containers nobody sees, a wait until Instagram has worked on them, then one publish call.
 * Everything before that call can fail or be repeated without a post, so the names Instagram refuses never cost a post
 * or make a second one. Collaborators go on the picture, the Reel or the carousel itself, and not on a story.
 */

const RULE = 'IG-9';
/** Meta's answers that mean "later": its own trouble (1, 2), rate limits (4, 17, 32, 613), and media it could not fetch or finish yet. */
const TRY_AGAIN = { codes: [1, 2, 4, 17, 32, 613], subcodes: [2207001, 2207003, 2207008, 2207027, 2207032, 2207052] };
/** "Action is blocked": it shares code 4 with the rate limit, and trying again makes it worse. */
const BLOCKED = 2207051;
const RECENT = 50;

/** Upstream stores the Page's token and the user's in one field. Reads use the user's, as upstream's own do. */
const readToken = (account: AccountRef) => {
  const [page, user] = account.token.split('___');
  return user || page;
};

const read = (http: Http, account: AccountRef, path: string) => readMeta(http, 'Instagram', `${GRAPH}/${path}`, readToken(account));

interface Media {
  id: string;
  caption?: string;
  permalink?: string;
  timestamp?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  like_count?: number;
  comments_count?: number;
  saved_count?: number;
  shares_count?: number;
  reposts_count?: number;
}

/** Instagram leaves the @ out of a caption it gives back to some apps. */
const withoutAt = (text: string) => text.replace(/@/g, '');

const block = (message: string): Issue => ({ ruleId: RULE, severity: 'block', message });

const labels = (settings: Record<string, unknown>) =>
  Array.isArray(settings.collaborators) ? settings.collaborators.flatMap((c: { label?: unknown } | null) => (typeof c?.label === 'string' ? collaboratorNames(c.label) : [])) : [];

export function instagramChecks(http: Http): PlatformChecks {
  async function options(account: AccountRef): Promise<PostingOptions> {
    const [me, quota] = await Promise.all([
      read(http, account, `${account.internalId}?fields=username`),
      read(http, account, `${account.internalId}/content_publishing_limit?fields=config,quota_usage`),
    ]);
    const username = (me.body as { username?: string } | null)?.username;
    if (!username) throw new Error('Instagram did not give the account');
    const [q] = (quota.body as { data?: { quota_usage?: number; config?: { quota_total?: number } }[] } | null)?.data ?? [];
    return {
      available: true,
      options: { username, maxCollaborators: getProfile('instagram')?.collaborators?.max.value ?? 0, used: q?.quota_usage ?? null, limit: q?.config?.quota_total ?? null },
    };
  }

  async function listed(account: AccountRef, limit: number, more = ''): Promise<Media[]> {
    const { status, body } = await read(http, account, `${account.internalId}/media?fields=id,caption,permalink,timestamp,media_type,media_url,thumbnail_url${more}&limit=${limit}`);
    const media = (body as { data?: Media[] } | null)?.data;
    if (status !== 200 || !Array.isArray(media)) throw new Error(`Instagram did not list the posts (${status})`);
    return media;
  }

  const shown = (m: Media): OwnPost => ({
    id: m.id,
    text: m.caption ?? '',
    picture: m.thumbnail_url ?? (m.media_type === 'VIDEO' ? undefined : m.media_url) ?? null,
    at: timeOf(m.timestamp),
    permalink: m.permalink ?? null,
  });

  /** Without the numbers: no real answer has confirmed those fields yet, and this list must not hang on them. */
  const recent = async (account: AccountRef): Promise<OwnPost[]> => (await listed(account, SHOWN)).map(shown);

  /**
   * developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media, read 2027-01-02. Saves, shares
   * and reposts are fields of a post since 22 April 2026 "for all versions", with `instagram_basic` and
   * `pages_read_engagement`: the insights permission is not needed. What the owner hides is left out of the answer.
   */
  async function posts(account: AccountRef): Promise<RankedPost[]> {
    const media = await listed(account, RANKED, ',like_count,comments_count,saved_count,shares_count,reposts_count');
    return media.map((m) => {
      const numbers = numbersOf([['likes', m.like_count], ['comments', m.comments_count], ['saves', m.saved_count], ['shares', m.shares_count], ['reposts', m.reposts_count]]);
      return { ...shown(m), files: true, numbers, rank: together(numbers) };
    });
  }

  async function lookup({ account, text, since }: CheckContext): Promise<LookupResult> {
    const { status, body, raw } = await read(http, account, `${account.internalId}/media?fields=id,caption,permalink,timestamp&limit=${RECENT}`);
    const media = (body as { data?: Media[] } | null)?.data;
    if (status !== 200 || !Array.isArray(media)) return { kind: 'not_found', certain: false, raw };
    const time = (m: Media) => Date.parse(m.timestamp ?? '');
    const after = since.getTime() - CLOCK_SKEW_MS;
    const match = media.find((m) => time(m) >= after && sameText(withoutAt(m.caption ?? ''), withoutAt(text)));
    // a post without words looks like any other one without words
    if (match && !text.trim()) return { kind: 'not_found', certain: false, never: true, raw };
    if (match) return { kind: 'found', externalId: match.id, ...(match.permalink ? { permalink: match.permalink } : {}), raw };
    // newest first: certain when the page is everything there is or reaches back past `since`
    const certain = media.length < RECENT || time(media[media.length - 1]) < after;
    return { kind: 'not_found', certain, raw };
  }

  /** The live post. When the answer to the publish call was lost, the ID on file is the container's, which has no link: then the post is looked for. */
  async function mediaOf(ctx: CheckContext, id: string): Promise<{ id?: string; permalink?: string; raw: RawResponse }> {
    const { status, body, raw } = await read(http, ctx.account, `${encodeURIComponent(id)}?fields=id,permalink,timestamp`);
    const media = body as Media | null;
    if (status === 200 && media?.permalink) return { id, permalink: media.permalink, raw };
    const found = await lookup(ctx);
    return found.kind === 'found' ? { id: found.externalId, permalink: found.permalink, raw: found.raw } : { raw };
  }

  return {
    platform: 'instagram',
    displayName: 'Instagram',
    mediaFormats: ['image', 'carousel', 'reel'],
    recent,
    best: { by: 'likes, comments, saves, shares and reposts together', posts },
    // Meta connects only professional accounts to an app
    accountTypes: ['business', 'creator'],
    // the first step after the pictures of a carousel only makes the carousel itself
    publishes: (pendingData) => {
      const p = pendingData as { postType?: string; carouselId?: string } | null;
      return p?.postType !== 'carousel' || !!p.carouselId;
    },

    posting: {
      ruleId: RULE,
      options,
      check(o, choices) {
        const names = collaboratorNames(choices.collaborators);
        const max = Number(o.maxCollaborators);
        const issues: Issue[] = [];
        if (choices.collaborators !== undefined && typeof choices.collaborators !== 'string') issues.push(block('Write the collaborators as text, for example "@name, @another".'));
        if (names.length > max) issues.push(block(`Instagram takes at most ${max} collaborators on a post. You named ${names.length}.`));
        for (const name of names) {
          const problem = collaboratorProblem(name, String(o.username));
          if (problem) issues.push(block(problem));
        }
        if (typeof o.used === 'number' && typeof o.limit === 'number' && o.used >= o.limit) {
          issues.push({ ruleId: RULE, severity: 'warn', message: `This account has used all ${o.limit} posts Instagram allows through apps in 24 hours. Pick a time when some of them are more than a day old.` });
        }
        return {
          settings: { post_type: 'post', ...(names.length ? { collaborators: names.map((label) => ({ label })) } : {}) },
          issues,
        };
      },
    },

    failure(err: unknown): PublishFailure | null {
      const unsure = afterServerError(err, 'Instagram', BLOCKED);
      if (unsure) return unsure;
      const f = classifyThrown(err, 'Instagram');
      const { answered, body } = answerOf(err);
      const e = errorOf(body);
      const raw: RawResponse = body ? { ...f.raw, body } : f.raw;
      if (e?.error_subcode === 2207018 || /collaborators/i.test(e?.message ?? '')) {
        return {
          class: 'permanent',
          mayHavePosted: false,
          reconnect: false,
          reason: 'Instagram did not accept one of the collaborators, so nothing was posted.',
          userHint: 'Check the spelling of each name. Each account must be public and must allow others to invite it. Then skip this post and write it again in Schedule with the right names.',
          raw,
        };
      }
      if (e?.error_subcode === 2207042) {
        return { class: 'permanent', mayHavePosted: false, reconnect: false, reason: 'This account has used all the posts Instagram allows through apps in 24 hours.', userHint: 'Retry tomorrow, or move this post to a later time.', raw };
      }
      if (e?.code === 190) return classifyHttpFailure({ ...raw, httpStatus: 401 }, 'Instagram');
      const unanswered = answered && !e && !(body as { status_code?: string } | null)?.status_code;
      if (unanswered || e?.is_transient || TRY_AGAIN.codes.includes(e?.code ?? 0) || TRY_AGAIN.subcodes.includes(e?.error_subcode ?? 0)) {
        if (e?.error_subcode === BLOCKED) return null;
        return { class: 'transient', mayHavePosted: true, reconnect: false, reason: 'Instagram had a problem on its side.', userHint: `${BRAND.name} checks whether Instagram got the post before it tries again.`, raw };
      }
      return null;
    },

    lookup,

    async verify(ctx: CheckContext, id: string): Promise<VerifyResult> {
      const { permalink, raw } = await mediaOf(ctx, id);
      return permalink ? { kind: 'live', permalink, raw } : { kind: 'pending', raw };
    },

    collaborators: {
      names: labels,
      async statuses(ctx: CheckContext, id: string): Promise<CollaboratorStatus[]> {
        const media = await mediaOf(ctx, id);
        const res = media.id ? await read(http, ctx.account, `${encodeURIComponent(media.id)}/collaborators?fields=id,username,invite_status`) : null;
        const listed = (res?.body as { data?: { username?: string; invite_status?: string }[] } | null)?.data;
        if (!Array.isArray(listed)) throw new Error('Instagram did not give the collaborators');
        return labels(ctx.settings ?? {}).map((name) => {
          const found = listed.find((c) => c.username?.toLowerCase() === name);
          // Meta's own sample spells it "Accpeted"
          const status = !found ? 'not_listed' : /^acc/i.test(found.invite_status ?? '') ? 'accepted' : 'waiting';
          return { name, status };
        });
      },
    },
  };
}
