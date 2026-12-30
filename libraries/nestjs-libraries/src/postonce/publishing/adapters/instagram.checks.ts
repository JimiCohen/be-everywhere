import type { CollaboratorStatus, LookupResult, PostingOptions, VerifyResult } from '../adapter';
import { classifyHttpFailure, classifyThrown, type PublishFailure, type RawResponse } from '../errors';
import { getProfile } from '../../profiles';
import { collaboratorNames, collaboratorProblem } from '../../composer/collaborators';
import type { Issue } from '../../validators/types';
import { CLOCK_SKEW_MS, TokenRejected, getJson, sameText, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Instagram through the API with Facebook Login (docs read 2026-12-30, listed in the profile). That login and not
 * Instagram Login, because Meta offers collaborators only there.
 *
 * A post is made in steps: containers nobody sees, a wait until Instagram has worked on them, then one publish call.
 * Everything before that call can fail or be repeated without a post, so the names Instagram refuses never cost a post
 * or make a second one. Collaborators go on the picture, the Reel or the carousel itself, and not on a story.
 */

/** The version the upstream provider calls; a test keeps the two the same. */
export const GRAPH = 'https://graph.facebook.com/v25.0';
const RULE = 'IG-9';
/** Meta's answers that mean "later": its own trouble (1, 2), rate limits (4, 17, 32, 613), and media it could not fetch or finish yet. */
const TRY_AGAIN = { codes: [1, 2, 4, 17, 32, 613], subcodes: [2207001, 2207003, 2207008, 2207027, 2207032, 2207052] };
const RECENT = 50;

/** Upstream stores the Page's token and the user's in one field. Reads use the user's, as upstream's own do. */
const readToken = (account: AccountRef) => {
  const [page, user] = account.token.split('___');
  return user || page;
};

interface MetaError {
  message?: string;
  code?: number;
  error_subcode?: number;
  is_transient?: boolean;
}
const errorOf = (body: unknown): MetaError | undefined => (body as { error?: MetaError } | null)?.error;

async function read(http: Http, account: AccountRef, path: string) {
  const res = await getJson(http, `${GRAPH}/${path}`, { Authorization: `Bearer ${readToken(account)}` });
  if (errorOf(res.body)?.code === 190) throw new TokenRejected('Instagram rejected the access token');
  return { ...res, raw: { httpStatus: res.status, body: res.body, retryAfterSec: res.retryAfterSec } as RawResponse };
}

interface Media {
  id: string;
  caption?: string;
  permalink?: string;
  timestamp?: string;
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

  async function lookup({ account, text, since }: CheckContext): Promise<LookupResult> {
    const { status, body, raw } = await read(http, account, `${account.internalId}/media?fields=id,caption,permalink,timestamp&limit=${RECENT}`);
    const media = (body as { data?: Media[] } | null)?.data;
    if (status !== 200 || !Array.isArray(media)) return { kind: 'not_found', certain: false, raw };
    const time = (m: Media) => Date.parse(m.timestamp ?? '');
    const after = since.getTime() - CLOCK_SKEW_MS;
    const match = media.find((m) => time(m) >= after && sameText(withoutAt(m.caption ?? ''), withoutAt(text)));
    // a post without words looks like any other one without words
    if (match && !text.trim()) return { kind: 'not_found', certain: false, raw };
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
      const f = classifyThrown(err, 'Instagram');
      const json = (err as { details?: { json?: string }[] } | null)?.details?.[0]?.json;
      let body: unknown = null;
      try {
        body = JSON.parse(json ?? '');
      } catch {
        // not Instagram's own answer: a gateway in front of it, or none at all
      }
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
      const unanswered = !!json && !e && !(body as { status_code?: string } | null)?.status_code;
      if (unanswered || e?.is_transient || TRY_AGAIN.codes.includes(e?.code ?? 0) || TRY_AGAIN.subcodes.includes(e?.error_subcode ?? 0)) {
        // 2207051 is Meta's "action is blocked": it shares code 4 with the rate limit, and trying again makes it worse
        if (e?.error_subcode === 2207051) return null;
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
