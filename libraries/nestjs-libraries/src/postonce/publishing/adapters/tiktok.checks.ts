import type { LookupResult, PostingOptions, VerifyResult } from '../adapter';
import { classifyThrown, type PublishFailure, type RawResponse } from '../errors';
import type { Issue, MediaInfo } from '../../validators/types';
import { TokenRejected, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * TikTok, Direct Post of a video through the Content Posting API (docs read 2026-12-25, listed in the profile).
 *
 * TikTok takes the bytes, answers with a `publish_id` and posts the video later, so a post starts as `processing`
 * and TikTok's status call decides. Three things follow from its docs:
 * - Without a `publish_id` nothing can be looked up (listing videos needs a permission PostOnce does not ask for),
 *   so an upload whose answer got lost goes to the owner and is never sent again.
 * - TikTok gives a link only to a video everyone may see. Any other one is handed to the owner to confirm (AR-2.10).
 * - An app TikTok has not audited may only post for "Only me", and only to a private account.
 */

const API = 'https://open.tiktokapis.com/v2/post/publish';
const RULE = 'TT-7';
const ONLY_ME = 'SELF_ONLY';
const EVERYONE = 'PUBLIC_TO_EVERYONE';

interface Refusal {
  reason: string;
  hint: string;
  transient?: true;
  reconnect?: true;
}

const LATER = 'Try again later, for example tomorrow.';
const NEW_VIDEO = 'Skip this post, change the video, and schedule it again.';
const SERVER_TROUBLE: Refusal = { reason: 'TikTok had a problem on its side and did not take the video.', hint: `Nothing to do. ${BRAND.name} tries again shortly.`, transient: true };

/** TikTok's error codes and the `fail_reason` of a post it dropped, in plain words. */
const REFUSALS: Record<string, Refusal> = {
  spam_risk_too_many_posts: { reason: 'TikTok says this account cannot make more posts through apps right now.', hint: LATER },
  reached_active_user_cap: { reason: `TikTok limits how many accounts can post through ${BRAND.name} in 24 hours, and that number is reached.`, hint: LATER },
  spam_risk_user_banned_from_posting: { reason: 'TikTok does not let this account post right now.', hint: 'Look at the account status in the TikTok app. Try again later.' },
  spam_risk_text: { reason: 'TikTok sees the text of this post as spam.', hint: 'Do not send it again as it is. Skip it and write a different text.' },
  spam_risk: { reason: 'TikTok sees this post as spam.', hint: 'Do not send it again as it is. Skip it and make a different post.' },
  unaudited_client_can_only_post_to_private_accounts: {
    reason: `TikTok has not audited ${BRAND.name} yet, so it takes posts only for a private account.`,
    hint: 'Set your TikTok account to private in the TikTok app, then retry.',
  },
  privacy_level_option_mismatch: { reason: 'TikTok no longer offers this account the audience you chose.', hint: 'Skip this post, then schedule it again and choose who can view it.' },
  scope_not_authorized: { reason: 'This connection has no permission to post to TikTok.', hint: 'Reconnect your TikTok account and allow posting, then retry.', reconnect: true },
  auth_removed: { reason: 'The permission to post to this account was taken away at TikTok.', hint: 'Reconnect your TikTok account, then retry.', reconnect: true },
  rate_limit_exceeded: { reason: `TikTok asked ${BRAND.name} to slow down.`, hint: `Nothing to do. ${BRAND.name} tries again shortly.`, transient: true },
  internal_error: SERVER_TROUBLE,
  internal: { reason: 'TikTok had a problem on its side and did not post the video.', hint: 'Retry to send it again.' },
  publish_cancelled: { reason: 'The post was cancelled at TikTok.', hint: 'Retry to send it again, or skip it.' },
  duration_check_failed: { reason: 'TikTok did not accept the length of this video.', hint: NEW_VIDEO },
  file_format_check_failed: { reason: 'TikTok did not accept the file format of this video.', hint: NEW_VIDEO },
  frame_rate_check_failed: { reason: 'TikTok did not accept the frame rate of this video.', hint: NEW_VIDEO },
  picture_size_check_failed: { reason: 'TikTok did not accept the width and height of this video.', hint: NEW_VIDEO },
};

function failureOf(r: Refusal, raw: RawResponse): PublishFailure {
  return { class: r.transient ? 'transient' : 'permanent', mayHavePosted: false, reconnect: !!r.reconnect, reason: r.reason, userHint: r.hint, raw };
}

interface Answer {
  /** "ok", TikTok's error code, or undefined when the answer is not TikTok's own */
  code?: string;
  data: Record<string, unknown>;
  text: string;
  raw: RawResponse;
}

function read(text: string): Pick<Answer, 'code' | 'data'> {
  try {
    const body = JSON.parse(text) as { data?: Record<string, unknown>; error?: { code?: string } } | null;
    return { code: body?.error?.code, data: body?.data ?? {} };
  } catch {
    return { data: {} };
  }
}

/** One POST. TikTok sends some errors with HTTP 200, so the `error.code` in the body is what counts. */
async function ask(http: Http, account: AccountRef, path: string, body?: object): Promise<Answer> {
  const res = await http(`${API}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json; charset=UTF-8' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const { code, data } = read(text);
  if (code === 'access_token_invalid') throw new TokenRejected('TikTok rejected the access token');
  return { code, data, text, raw: { httpStatus: res.status, ...(code ? { code } : {}), body: Object.keys(data).length ? data : text } };
}

interface TikTokOptions {
  nickname: string;
  username: string;
  privacyOptions: string[];
  /** the ones this app may use: all of them once audited */
  allowedPrivacy: string[];
  audited: boolean;
  publicAccount: boolean;
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxDurationSec: number;
}

const block = (message: string): Issue => ({ ruleId: RULE, severity: 'block', message });

/** The person's choices against what the account may do now, as TikTok's content sharing guidelines ask. */
function checkChoices(o: TikTokOptions, choices: Record<string, unknown>, media: MediaInfo[]) {
  const issues: Issue[] = [];
  const on = (key: string) => choices[key] === true;
  const privacy = typeof choices.privacy_level === 'string' && choices.privacy_level ? choices.privacy_level : undefined;
  const own = on('disclose') && on('brand_organic_toggle');
  const branded = on('disclose') && on('brand_content_toggle');

  if (!privacy) issues.push(block('Choose who can view this video.'));
  else if (!o.privacyOptions.includes(privacy)) issues.push(block('This TikTok account does not offer that audience. Choose who can view this video again.'));
  else if (!o.allowedPrivacy.includes(privacy)) issues.push(block(`TikTok has not audited ${BRAND.name} yet, so it can only post videos that only you can see.`));

  if (on('comment') && o.commentDisabled) issues.push(block('Comments are turned off in the settings of this TikTok account, so they cannot be turned on here.'));
  if (on('duet') && o.duetDisabled) issues.push(block('Duets are turned off in the settings of this TikTok account, so they cannot be turned on here.'));
  if (on('stitch') && o.stitchDisabled) issues.push(block('Stitches are turned off in the settings of this TikTok account, so they cannot be turned on here.'));

  if (on('disclose') && !own && !branded) issues.push(block('You need to indicate if your content promotes yourself, a third party, or both.'));
  if (branded && privacy === ONLY_ME) issues.push(block('Branded content visibility cannot be set to private.'));

  const seconds = Math.ceil(Math.max(0, ...media.map((m) => m.durationSec ?? 0)));
  if (seconds > o.maxDurationSec) issues.push(block(`This video is ${seconds} seconds long. This TikTok account can post videos of up to ${o.maxDurationSec} seconds.`));

  if (!o.audited && o.publicAccount) {
    issues.push({ ruleId: RULE, severity: 'warn', message: `Until TikTok has audited ${BRAND.name}, it takes posts only for a private account. Set your TikTok account to private in the TikTok app before this post goes out.` });
  }

  return {
    settings: {
      ...(privacy ? { privacy_level: privacy } : {}),
      comment: on('comment'),
      duet: on('duet'),
      stitch: on('stitch'),
      video_made_with_ai: on('video_made_with_ai'),
      brand_organic_toggle: own,
      brand_content_toggle: branded,
      content_posting_method: 'DIRECT_POST',
    },
    issues,
  };
}

/** `POSTONCE_TIKTOK_AUDITED=true` on the server says that TikTok has audited the app. Anything else means not yet. */
const auditedByTikTok = () => process.env.POSTONCE_TIKTOK_AUDITED === 'true';

export function tiktokChecks(http: Http, audited: () => boolean = auditedByTikTok): PlatformChecks {
  const status = (ctx: CheckContext, publishId: string) => ask(http, ctx.account, '/status/fetch/', { publish_id: publishId });

  async function options(account: AccountRef): Promise<PostingOptions> {
    const a = await ask(http, account, '/creator_info/query/');
    const refusal = a.code && a.code !== 'ok' ? REFUSALS[a.code] : undefined;
    if (refusal && !refusal.transient) return { available: false, reason: `${refusal.reason} ${refusal.hint}` };
    if (a.code !== 'ok') throw new Error('TikTok did not give the creator info');
    const d = a.data;
    const privacyOptions = Array.isArray(d.privacy_level_options) ? d.privacy_level_options.map(String) : [];
    const isAudited = audited();
    const o: TikTokOptions = {
      nickname: String(d.creator_nickname ?? ''),
      username: String(d.creator_username ?? ''),
      privacyOptions,
      allowedPrivacy: isAudited ? privacyOptions : privacyOptions.filter((p) => p === ONLY_ME),
      audited: isAudited,
      publicAccount: privacyOptions.includes(EVERYONE),
      commentDisabled: d.comment_disabled === true,
      duetDisabled: d.duet_disabled === true,
      stitchDisabled: d.stitch_disabled === true,
      maxDurationSec: Number(d.max_video_post_duration_sec) || 0,
    };
    return { available: true, options: { ...o } };
  }

  return {
    platform: 'tiktok',
    displayName: 'TikTok',
    // TikTok takes bytes for an hour after the start; a shorter claim would call a slow upload lost while it runs
    leaseMs: 70 * 60_000,
    mediaFormats: ['video'],
    posting: { ruleId: RULE, options, check: (o, choices, media) => checkChoices(o as unknown as TikTokOptions, choices, media) },

    receipt: (pendingData) => (pendingData as { publishId?: string } | undefined)?.publishId,

    // the upstream provider posts for everyone when no audience is set
    refuse: (settings) =>
      settings.privacy_level ? null : { reason: `Nobody chose who can view this video, so ${BRAND.name} did not post it.`, userHint: 'Skip this post, then schedule it again and choose who can view it.' },

    // TikTok posts nothing before it has every byte, and a lost answer to the bytes is not thrown (the provider hands
    // the receipt over). So whatever is thrown here happened before the video was there.
    failure(err: unknown): PublishFailure | null {
      const e = (err ?? {}) as { type?: string; message?: string; details?: { json?: string }[] };
      const answer = e.details?.[0]?.json ?? '';
      const { code } = read(answer);
      const refusal = code ? REFUSALS[code] : undefined;
      if (refusal) return failureOf(refusal, { code, body: answer });
      const f = classifyThrown(err, 'TikTok');
      const noAnswer = e.type ? !code && /^unknown error$/i.test(e.message ?? '') : f.class === 'transient';
      return noAnswer ? failureOf(SERVER_TROUBLE, f.raw) : null;
    },

    async lookup(ctx: CheckContext): Promise<LookupResult> {
      if (!ctx.externalId) return { kind: 'not_found', certain: false, never: true, raw: { code: 'no_receipt', body: { note: 'TikTok gave no publish_id for this upload' } } };
      const a = await status(ctx, ctx.externalId);
      const state = a.code === 'ok' ? a.data.status : undefined;
      // still at the upload can mean that it broke off, so that is neither posted nor surely absent
      if (state === 'FAILED') return { kind: 'not_found', certain: true, raw: a.raw };
      if (state === 'PUBLISH_COMPLETE') return { kind: 'found', externalId: ctx.externalId, raw: a.raw };
      return { kind: 'not_found', certain: false, raw: a.raw };
    },

    async verify(ctx: CheckContext, publishId: string): Promise<VerifyResult> {
      const a = await status(ctx, publishId);
      const state = a.code === 'ok' ? a.data.status : undefined;
      if (state === 'FAILED') {
        const r = REFUSALS[String(a.data.fail_reason)] ?? { reason: 'TikTok did not post this video.', hint: 'Look at the video and the account in the TikTok app. Retry sends the same video again.' };
        return { kind: 'failed', failure: failureOf({ ...r, transient: undefined }, a.raw) };
      }
      if (state !== 'PUBLISH_COMPLETE') return { kind: 'pending', raw: a.raw };
      if (ctx.settings?.privacy_level !== EVERYONE) {
        return {
          kind: 'unverifiable',
          reason: `TikTok says the video is posted. It gives no link to a video that not everyone can see, so ${BRAND.name} cannot open it to check.`,
          userHint: 'Look in the TikTok app. If the video is there, mark it as posted. If it is not, post it on TikTok by hand and mark it as posted, or skip it.',
          raw: a.raw,
        };
      }
      // an int64: JSON.parse would round it, so the digits come from the text. TikTok adds it after its review.
      const [, id] = /"publicaly_available_post_id"\s*:\s*\[\s*"?(\d+)/.exec(a.text) ?? [];
      const creator = id ? await options(ctx.account) : null;
      const handle = (creator?.available && creator.options.username) || ctx.account.profile;
      if (!id || !handle) return { kind: 'pending', raw: a.raw };
      return { kind: 'live', permalink: `https://www.tiktok.com/@${handle}/video/${id}`, raw: a.raw };
    },
  };
}
