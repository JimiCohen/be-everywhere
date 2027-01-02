import type { LookupResult, PostingOptions, RankedPost, VerifyResult } from '../adapter';
import { classifyThrown, type PublishFailure, type RawResponse } from '../errors';
import { getProfile } from '../../profiles';
import { countText } from '../../validators/count';
import type { Issue } from '../../validators/types';
import { CLOCK_SKEW_MS, TokenRejected, getJson, numbersOf, sameText, type AccountRef, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * YouTube, a resumable upload through the Data API (docs read 2026-12-30, listed in the profile). The video exists only
 * once YouTube has the last byte, and the upload can always be asked how far it is. So after trouble the same upload
 * goes on, which cannot make a second video, and a new one is started only when the first surely made none.
 */

const NAME = 'YouTube';
const API = 'https://www.googleapis.com/youtube/v3';
const RULE = 'YT-9';
const AUDIENCES = ['public', 'unlisted', 'private'];
const LIST = 50;

/** Google's reasons that need words of ours: whose limit it is, and what helps. */
const REFUSALS: Record<string, { reason: string; hint: string }> = {
  quotaExceeded: { reason: `${BRAND.name} has used all the uploads Google allows it in one day, for all its users together.`, hint: 'Retry tomorrow, or upload the video on YouTube by hand and mark this post as posted.' },
  uploadLimitExceeded: { reason: 'YouTube says this channel cannot upload more videos today.', hint: 'Retry tomorrow.' },
  youtubeSignupRequired: { reason: 'This Google account has no YouTube channel.', hint: 'Make a channel on YouTube first, or connect the Google account that owns it.' },
};

/** Why YouTube dropped a video it had taken (`failureReason`, `rejectionReason`). */
const DROPPED: Record<string, string> = {
  duplicate: 'the channel already has the same video',
  length: 'the video is too long for this channel',
  copyright: 'of a copyright claim',
  claim: 'of a copyright claim',
  trademark: 'of a trademark complaint',
  inappropriate: 'YouTube sees the content as inappropriate',
  termsOfUse: "it breaks YouTube's terms",
  legal: 'of a legal complaint',
  codec: 'YouTube cannot read this kind of video file',
  conversion: 'YouTube could not convert the file',
  invalidFile: 'YouTube cannot read the file',
  emptyFile: 'the file was empty',
  tooSmall: 'the file is too small',
  uploadAborted: 'the upload broke off',
  uploaderAccountSuspended: 'the account is suspended',
  uploaderAccountClosed: 'the account is closed',
};

interface GoogleError {
  code?: number;
  message?: string;
  errors?: { reason?: string }[];
}
interface Listed {
  snippet?: { title?: string; description?: string; publishedAt?: string };
  contentDetails?: { videoId?: string };
}
interface Video {
  id: string;
  snippet?: { title?: string; description?: string; publishedAt?: string; thumbnails?: { medium?: { url?: string } } };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
  status?: Status;
}
interface Status {
  uploadStatus?: string;
  privacyStatus?: string;
  failureReason?: string;
  rejectionReason?: string;
}

const address = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const block = (ruleId: string, message: string): Issue => ({ ruleId, severity: 'block', message });

function checkChoices(choices: Record<string, unknown>) {
  const issues: Issue[] = [];
  const title = typeof choices.title === 'string' ? choices.title.trim() : '';
  const rules = getProfile('youtube')?.fields.title;
  const max = rules?.maxLength?.value ?? 0;
  const refused = rules?.forbidden?.value.filter((c) => title.includes(c)) ?? [];
  const length = countText(title, 'codepoints');
  if (!title) issues.push(block('YT-1', 'Write a title for the video.'));
  else if (length > max) issues.push(block('YT-1', `The title is ${length} of ${max} characters. Shorten it.`));
  else if (refused.length) issues.push(block('YT-1', `${NAME} does not take ${refused.join(' or ')} in the title.`));

  const type = AUDIENCES.find((a) => a === choices.type);
  if (!type) issues.push(block(RULE, 'Choose who can see this video.'));
  const kids = ['yes', 'no'].find((a) => a === choices.selfDeclaredMadeForKids);
  if (!kids) issues.push(block(RULE, 'Say whether this video is made for kids.'));

  return {
    settings: {
      title,
      ...(type ? { type } : {}),
      ...(kids ? { selfDeclaredMadeForKids: kids } : {}),
      tags: [],
      made_with_ai: choices.made_with_ai === true,
    },
    issues,
  };
}

export function youtubeChecks(http: Http): PlatformChecks {
  async function read(account: AccountRef, path: string) {
    const res = await getJson(http, `${API}/${path}`, { Authorization: `Bearer ${account.token}` });
    if (res.status === 401) throw new TokenRejected('YouTube rejected the access token');
    const items = (res.body as { items?: unknown[] } | null)?.items;
    return { items: res.status === 200 && Array.isArray(items) ? items : null, raw: { httpStatus: res.status, body: res.body, retryAfterSec: res.retryAfterSec } as RawResponse };
  }

  async function options(account: AccountRef): Promise<PostingOptions> {
    const { items } = await read(account, `channels?part=snippet&id=${encodeURIComponent(account.internalId)}`);
    const title = (items?.[0] as { snippet?: { title?: string } } | undefined)?.snippet?.title;
    if (!title) throw new Error('YouTube did not give the channel');
    return { available: true, options: { channel: title } };
  }

  /** The latest videos in the channel's own list of uploads. */
  async function uploads(account: AccountRef) {
    const channel = await read(account, `channels?part=contentDetails&id=${encodeURIComponent(account.internalId)}`);
    const list = (channel.items?.[0] as { contentDetails?: { relatedPlaylists?: { uploads?: string } } } | undefined)?.contentDetails?.relatedPlaylists?.uploads;
    if (!list) return { items: null, raw: channel.raw };
    return read(account, `playlistItems?part=snippet,contentDetails&maxResults=${LIST}&playlistId=${encodeURIComponent(list)}`);
  }

  /**
   * developers.google.com/youtube/v3/docs/videos, read 2027-01-02. Put in order by views alone: the developer policies
   * (III.E.4.h) forbid new numbers made from YouTube's, and name a score of likes and views as one.
   */
  async function posts(account: AccountRef): Promise<RankedPost[]> {
    const { items, raw } = await uploads(account);
    if (!items) throw new Error(`YouTube did not list the videos (${raw.httpStatus})`);
    const ids = (items as Listed[]).flatMap((i) => i.contentDetails?.videoId ?? []);
    if (!ids.length) return [];
    const videos = await read(account, `videos?part=snippet,statistics,status&id=${ids.map(encodeURIComponent).join(',')}`);
    if (!videos.items) throw new Error(`YouTube did not give the videos (${videos.raw.httpStatus})`);
    return (videos.items as Video[])
      .filter((v) => v.status?.privacyStatus === 'public')
      .map(({ id, snippet: s, statistics: n }) => {
        const numbers = numbersOf([['views', n?.viewCount], ['likes', n?.likeCount], ['comments', n?.commentCount]]);
        const at = Date.parse(s?.publishedAt ?? '');
        return {
          id,
          text: [s?.title, s?.description].filter(Boolean).join('\n\n'),
          picture: s?.thumbnails?.medium?.url ?? null,
          at: Number.isNaN(at) ? null : new Date(at).toISOString(),
          permalink: address(id),
          files: true,
          numbers,
          rank: numbers.find((x) => x.name === 'views')?.count ?? null,
        };
      });
  }

  return {
    platform: 'youtube',
    displayName: NAME,
    mediaFormats: ['video'],
    recent: posts,
    // each read is three calls of the day's quota that all channels share, and uploads are checked with it too
    keepPostsMs: 10 * 60_000,
    best: { by: 'views', posts },
    // every step after the start sends bytes, and the last of them makes the video
    // with an ID the video is there, and only its thumbnail is left
    publishes: (pendingData) => !(pendingData as { videoId?: string } | null)?.videoId,
    resumes: true,

    posting: { ruleId: RULE, options, check: (_options, choices) => checkChoices(choices) },

    // without an audience YouTube makes the video public
    refuse: (settings) =>
      AUDIENCES.includes(String(settings.type)) && settings.title && settings.selfDeclaredMadeForKids
        ? null
        : { reason: `Nobody chose who can see this video or whether it is made for kids, or its title is missing, so ${BRAND.name} did not post it.`, userHint: 'Skip this post, then schedule it again and fill in the YouTube part.' },

    failure(err: unknown): PublishFailure | null {
      const f = classifyThrown(err, NAME);
      if (f.reconnect) return null;
      const { type, details } = (err ?? {}) as { type?: string; details?: { json?: string }[] };
      if (type !== 'bad_body' || !details?.length) return null;
      let error: GoogleError | undefined;
      try {
        const body = JSON.parse(details[0].json ?? '') as { error?: GoogleError; status?: number } | null;
        // no answer of Google's: the provider's own words, or the file could not be read from the storage
        if (body && !body.error) return null;
        error = body?.error;
      } catch {
        // a gateway in front of Google
      }
      const raw: RawResponse = error ? { ...f.raw, body: { error } } : f.raw;
      const why = error?.errors?.[0]?.reason ?? '';
      const refusal = REFUSALS[why];
      if (refusal) return { class: 'permanent', mayHavePosted: false, reconnect: false, reason: refusal.reason, userHint: refusal.hint, raw };
      if (!error || (error.code ?? 0) >= 500 || error.code === 429 || why === 'rateLimitExceeded') {
        return { class: 'transient', mayHavePosted: true, reconnect: false, reason: `${NAME} had a problem on its side.`, userHint: `${BRAND.name} checks whether ${NAME} got the video before it tries again.`, raw };
      }
      return null;
    },

    async lookup({ account, text, since, settings }: CheckContext): Promise<LookupResult> {
      const { items, raw } = await uploads(account);
      const after = since.getTime() - CLOCK_SKEW_MS;
      const match = ((items ?? []) as Listed[]).find(
        ({ snippet: s }) => Date.parse(s?.publishedAt ?? '') >= after && sameText(s?.title ?? '', String(settings?.title ?? '')) && sameText(s?.description ?? '', text),
      );
      const id = match?.contentDetails?.videoId;
      // YouTube does not say whether private videos, or ones it still works on, are in the list: "not there" proves nothing
      return id ? { kind: 'found', externalId: id, permalink: address(id), raw } : { kind: 'not_found', certain: false, raw };
    },

    async verify({ account, settings }: CheckContext, id: string): Promise<VerifyResult> {
      const { items, raw } = await read(account, `videos?part=status&id=${encodeURIComponent(id)}`);
      const s = (items?.[0] as { status?: Status } | undefined)?.status;
      if (s?.uploadStatus === 'processed') {
        if (!s.privacyStatus || s.privacyStatus === settings?.type) return { kind: 'live', permalink: address(id), raw };
        const reason = `The video is on YouTube, but YouTube shows it as "${s.privacyStatus}" and you chose "${String(settings?.type)}".`;
        return { kind: 'failed', failure: { class: 'permanent', mayHavePosted: false, reconnect: false, reason, userHint: `Open ${address(id)} in YouTube Studio and change who can see it. Then mark this post as posted.`, raw } };
      }
      if (s?.uploadStatus === 'failed' || s?.uploadStatus === 'rejected' || s?.uploadStatus === 'deleted') {
        const why = DROPPED[s.rejectionReason ?? s.failureReason ?? ''];
        const reason = s.uploadStatus === 'deleted' ? 'The video was deleted on YouTube.' : `YouTube took the video and then dropped it${why ? ` because ${why}` : ''}.`;
        return { kind: 'failed', failure: { class: 'permanent', mayHavePosted: false, reconnect: false, reason, userHint: 'Look at the video in YouTube Studio. Then skip this post, and schedule it again with another video if you want.', raw } };
      }
      return { kind: 'pending', raw };
    },
  };
}
