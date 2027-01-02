import twitterText from 'twitter-text';
import { stripLinks } from '@gitroom/helpers/utils/strip.links';
import type { LookupResult, VerifyResult } from '../adapter';
import { classifyThrown, type PublishFailure } from '../errors';
import { CLOCK_SKEW_MS, TokenRejected, isArmed, sameText, type AccountRef, type CheckContext, type PlatformChecks } from './upstream.adapter';

/**
 * X API v2. Lookup reads the account's own posts since the target was
 * scheduled (GET /2/users/:id/tweets with start_time), verification reads the
 * post by ID (GET /2/tweets/:id). Both are paid reads (profile pricingUsd.read),
 * so each is one bounded request. X puts a t.co address in place of every link,
 * also of a bare domain, so the words are compared without the links, and the links by where X says they lead
 * (`entities.urls`, D-214). Sources: docs.x.com/x-api/users/get-posts, /posts/get-post-by-id, /fundamentals/data-dictionary.
 */

/** Signed reads with the account's own token (OAuth 2 bearer or OAuth 1.0a, as upstream stores it). */
export interface XReader {
  /** posts by the account since `startTime`, replies and reposts excluded, at most `max` */
  timeline(account: AccountRef, startTime: Date, max: number): Promise<{ status: number; body: unknown }>;
  tweet(account: AccountRef, id: string): Promise<{ status: number; body: unknown }>;
}

const PAGE = 20;

const MEDIA_LINK = /\s*https:\/\/t\.co\/\w+$/;

/** The words the provider really sends: with this setting it takes the links out. */
const sentText = (text: string) => (process.env.STRIP_LINKS_FROM_X_POSTS ? stripLinks(text) : text);

/** Every link as the same word, found the way X finds them. */
const linksAlike = (text: string) =>
  twitterText
    .extractUrlsWithIndices(text)
    .reverse()
    .reduce((t, { indices: [from, to] }) => `${t.slice(0, from)}URL${t.slice(to)}`, text);

interface XLink {
  start?: number;
  url?: string;
  expanded_url?: string;
  media_key?: string;
}

/** X's own link to the files of a post, as X marks it. A link somebody typed is not one, wherever it stands. */
const isMedia = (link: XLink) => !!link.media_key || /\/(photo|video)\/\d+$/.test(link.expanded_url ?? '');

/** An address without what X may write another way: http or https, capitals in the domain, a last slash. */
const address = (link: string) => {
  try {
    const { host, pathname, search, hash } = new URL(/^https?:/i.test(link) ? link : `https://${link}`);
    return `${host}${pathname.replace(/\/$/, '')}${search}${hash}`;
  } catch {
    return link;
  }
};

/** Do the links of a post lead where ours do? Not when X does not say so. `media`: X's own link to the files. */
const sameLinks = (links: XLink[], media: string | undefined, sent: string) => {
  const theirs = links
    .filter((l) => !media || l.url !== media)
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
    .map((l) => address(decode(l.expanded_url ?? '')));
  const ours = twitterText.extractUrlsWithIndices(sent).map(({ url }) => address(url));
  return ours.length === theirs.length && ours.every((link, i) => link === theirs[i]);
};

/**
 * Only the letters and digits, without anything that could be a link. X's list of domain endings is newer than ours, so
 * two texts that are the same in this form may be the same post: too little to say it is ours, enough to not send again.
 */
const bareWords = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/\S*[^\s.]\.[^\s.]\S*/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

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
    mediaFormats: ['image', 'video'],
    publishes: (pendingData) => isArmed(pendingData),

    /** a refused token: X made nothing. The rest is left to the lookup */
    failure(err: unknown): PublishFailure | null {
      const f = classifyThrown(err, 'X');
      return f.reconnect ? f : null;
    },

    async lookup({ account, text, since, files }: CheckContext): Promise<LookupResult> {
      const res = await reader.timeline(account, new Date(since.getTime() - CLOCK_SKEW_MS), PAGE);
      if (res.status === 401) throw new TokenRejected('X rejected the access token');
      const raw = { httpStatus: res.status, body: res.body };
      if (res.status !== 200) return { kind: 'not_found', certain: false, raw };
      const body = res.body as { data?: { id: string; text?: string; entities?: { urls?: XLink[] } }[]; meta?: { next_token?: string } };
      const sent = sentText(text);
      const posts = (body.data ?? []).map((t) => ({ id: t.id, said: decode(t.text ?? ''), links: t.entities?.urls ?? [] }));
      const match = posts.find(({ said, links }) => {
        // X ends the text of a post that has media with a link to that media: without one it is another post
        const media = files?.length ? said.match(MEDIA_LINK)?.[0] : '';
        if (media === undefined || (media && !links.some((l) => l.url === media.trim() && isMedia(l)))) return false;
        return sameText(linksAlike(media ? said.replace(MEDIA_LINK, '') : said), linksAlike(sent)) && sameLinks(links, media.trim(), sent);
      });
      // pictures without words: nothing tells two of them apart
      if (match && !sent.trim()) return { kind: 'not_found', certain: false, never: true, raw };
      if (match) return { kind: 'found', externalId: match.id, permalink: xPermalink(account, match.id), raw };
      // start_time bounds the list to posts made since the target was scheduled: no next page means it is complete
      const close = posts.some(({ said }) => bareWords(said) === bareWords(sent));
      return { kind: 'not_found', certain: !close && !body.meta?.next_token, raw };
    },

    async verify({ account }: CheckContext, id: string): Promise<VerifyResult> {
      const res = await reader.tweet(account, id);
      if (res.status === 401) throw new TokenRejected('X rejected the access token');
      const raw = { httpStatus: res.status, body: res.body };
      const data = (res.body as { data?: { id?: string } })?.data;
      if (res.status === 200 && data?.id === id) return { kind: 'live', permalink: xPermalink(account, id), raw };
      return { kind: 'pending', raw };
    },
  };
}

/** X returns post text with &amp; &lt; &gt; escaped. */
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
