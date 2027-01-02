import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blueskyChecks } from './bluesky.checks';
import { facebookChecks } from './facebook.checks';
import { instagramChecks } from './instagram.checks';
import { mastodonChecks } from './mastodon.checks';
import { threadsChecks } from './threads.checks';
import { youtubeChecks } from './youtube.checks';
import { NumbersNotAllowed } from '../adapter';
import { TokenRejected, type Http, type PlatformChecks } from './upstream.adapter';
import { account } from './testing/fake-platforms';

/** D-228: the numbers of an account's own posts, each as its platform gives them. */
type Answer = { status?: number; body: unknown };
const http = (answer: (url: URL, headers: Record<string, string>) => Answer) => {
  const asked: URL[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(url);
    expect(init?.method).toBe('GET');
    const { status = 200, body } = answer(url, (init?.headers ?? {}) as Record<string, string>);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as Http;
  return { fetch, asked };
};
const best = (checks: PlatformChecks, over = {}) => checks.best!.posts(account(over));
const AT = '2027-01-01T09:00:00.000Z';

describe('D-228 what did best, read at each platform', () => {
  beforeEach(() => vi.stubEnv('POSTONCE_THREADS_INSIGHTS', 'true'));
  afterEach(() => vi.unstubAllEnvs());

  it('Mastodon: public posts and their numbers, read without the token', async () => {
    const status = { id: '1', url: 'https://m.example/@a/1', content: '<p>Words &amp; more</p>', created_at: AT, visibility: 'public', media_attachments: [{ preview_url: 'https://m.example/p.jpg' }], favourites_count: 5, reblogs_count: 2, replies_count: 1 };
    const { fetch, asked } = http((_, headers) => (expect(headers.Authorization).toBeUndefined(), { body: [status] }));
    expect(await best(mastodonChecks(fetch, () => 'https://m.example'), { internalId: '7' })).toEqual([
      { id: '1', text: 'Words & more', picture: 'https://m.example/p.jpg', at: AT, permalink: 'https://m.example/@a/1', files: true, numbers: [{ name: 'favourites', count: 5 }, { name: 'boosts', count: 2 }, { name: 'replies', count: 1 }], rank: 8 },
    ]);
    expect(asked[0].pathname).toBe('/api/v1/accounts/7/statuses');
    expect(Object.fromEntries(asked[0].searchParams)).toEqual({ limit: '40', exclude_reblogs: 'true', exclude_replies: 'true' });
  });

  it('Bluesky: posts of the account, not what it reposted', async () => {
    const post = (id: string, over = {}) => ({ post: { uri: `at://did:plc:a/app.bsky.feed.post/${id}`, record: { text: `Words ${id}`, createdAt: AT }, likeCount: 3, repostCount: 1, replyCount: 0, quoteCount: 1, ...over } });
    const { fetch, asked } = http(() => ({
      body: { feed: [post('1', { embed: { media: { images: [{ thumb: 'https://cdn.example/t.jpg' }] } } }), { ...post('2'), reason: { $type: 'app.bsky.feed.defs#reasonRepost' } }, post('3', { embed: { external: { thumb: 'https://cdn.example/link.jpg' } }, likeCount: undefined })] },
    }));
    const posts = await best(blueskyChecks(fetch), { internalId: 'did:plc:a' });
    expect(posts).toEqual([
      { id: 'at://did:plc:a/app.bsky.feed.post/1', text: 'Words 1', picture: 'https://cdn.example/t.jpg', at: AT, permalink: 'https://bsky.app/profile/did:plc:a/post/1', files: true, numbers: [{ name: 'likes', count: 3 }, { name: 'reposts', count: 1 }, { name: 'replies', count: 0 }, { name: 'quotes', count: 1 }], rank: 5 },
      expect.objectContaining({ picture: 'https://cdn.example/link.jpg', files: false, numbers: [{ name: 'reposts', count: 1 }, { name: 'replies', count: 0 }, { name: 'quotes', count: 1 }], rank: 2 }),
    ]);
    expect(asked[0].origin).toBe('https://public.api.bsky.app');
  });

  it('Bluesky: links that are only shown short, or stand beside the text, are whole again', async () => {
    const link = (text: string, shown: string, uri: string) => {
      const byteStart = Buffer.from(text.slice(0, text.indexOf(shown))).length;
      return { index: { byteStart, byteEnd: byteStart + Buffer.from(shown).length }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] };
    };
    const text = '🌱 See a.example/long... and our page, now';
    const item = (record: object, embed?: object) => ({ post: { uri: 'at://x/app.bsky.feed.post/1', record: { createdAt: AT, ...record }, embed } });
    const { fetch } = http(() => ({
      body: {
        feed: [
          item({ text, facets: [link(text, 'our page', 'https://a.example/page'), link(text, 'a.example/long...', 'https://a.example/longer/address')] }, { external: { uri: 'https://a.example/longer/address' } }),
          item({ text: 'Read this' }, { external: { uri: 'https://b.example/card' } }),
          item({ text: 'Broken', facets: [{ index: {}, features: [{ uri: 'https://c.example' }] }, {}] }),
        ],
      },
    }));
    expect((await best(blueskyChecks(fetch), { internalId: 'did:plc:a' })).map((p) => p.text)).toEqual([
      '🌱 See https://a.example/longer/address and our page (https://a.example/page), now',
      'Read this\n\nhttps://b.example/card',
      'Broken',
    ]);
  });

  it('Mastodon: a content warning is part of the words', async () => {
    const { fetch } = http(() => ({ body: [{ id: '1', spoiler_text: 'Fire', content: '<p>Words</p>' }] }));
    expect((await best(mastodonChecks(fetch, () => 'https://m.example')))[0].text).toBe('Fire\n\nWords');
  });

  it('YouTube: the rank is the views alone, never a number made from several (policy III.E.4.h); only public videos', async () => {
    const video = (id: string, privacyStatus: string, statistics: object) => ({ id, snippet: { title: 'Title', description: 'About it', publishedAt: '2027-01-01T09:00:00Z', thumbnails: { medium: { url: 'https://i.example/m.jpg' } } }, statistics, status: { privacyStatus } });
    const { fetch, asked } = http((url) => {
      if (url.pathname.endsWith('/channels')) return { body: { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] } };
      if (url.pathname.endsWith('/playlistItems')) return { body: { items: [{ contentDetails: { videoId: 'a' } }, { contentDetails: { videoId: 'b' } }] } };
      return { body: { items: [video('a', 'public', { viewCount: '120', likeCount: '9' }), video('b', 'private', { viewCount: '2' })] } };
    });
    const checks = youtubeChecks(fetch);
    expect(await best(checks)).toEqual([
      { id: 'a', text: 'Title\n\nAbout it', picture: 'https://i.example/m.jpg', at: AT, permalink: 'https://www.youtube.com/watch?v=a', files: true, numbers: [{ name: 'views', count: 120 }, { name: 'likes', count: 9 }], rank: 120 },
    ]);
    expect(checks.best!.by).toBe('views');
    expect(asked[2].searchParams.get('id')).toBe('a,b');
  });

  it('YouTube: a channel without videos has none, and a refusal is not an empty list', async () => {
    const answers = (items: unknown, status = 200) => http((url) => (url.pathname.endsWith('/channels') ? { body: { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] } } : { status, body: { items } }));
    expect(await best(youtubeChecks(answers([]).fetch))).toEqual([]);
    await expect(best(youtubeChecks(answers(undefined, 403).fetch))).rejects.toThrow('YouTube did not list the videos (403)');
  });

  it('Facebook: reactions, comments and shares; no shares in the answer is not a zero we made up', async () => {
    const { fetch, asked } = http(() => ({
      body: {
        data: [
          { id: '1_2', message: 'Words', created_time: '2027-01-01T09:00:00+0000', permalink_url: '/2', full_picture: 'https://cdn.example/p.jpg', reactions: { summary: { total_count: 4 } }, comments: { summary: { total_count: 1 } }, shares: { count: 2 } },
          { id: '1_3', message: 'More', created_time: '2027-01-01T09:00:00+0000', reactions: { summary: { total_count: 1 } }, comments: { summary: { total_count: 0 } } },
        ],
      },
    }));
    expect(await best(facebookChecks(fetch))).toEqual([
      { id: '1_2', text: 'Words', picture: 'https://cdn.example/p.jpg', at: AT, permalink: 'https://www.facebook.com/2', files: true, numbers: [{ name: 'reactions', count: 4 }, { name: 'comments', count: 1 }, { name: 'shares', count: 2 }], rank: 7 },
      { id: '1_3', text: 'More', picture: null, at: AT, permalink: null, files: false, numbers: [{ name: 'reactions', count: 1 }, { name: 'comments', count: 0 }], rank: 1 },
    ]);
    expect(asked[0].searchParams.get('fields')).toContain('reactions.summary(total_count).limit(0)');
  });

  it('Instagram: likes, comments, saves, shares and reposts as fields of the post, so without the insights permission', async () => {
    const { fetch, asked } = http(() => ({
      body: {
        data: [
          { id: '1', caption: 'Words', media_type: 'IMAGE', media_url: 'https://cdn.example/p.jpg', permalink: 'https://www.instagram.com/p/A/', timestamp: '2027-01-01T09:00:00+0000', like_count: 10, comments_count: 2, saved_count: 3, shares_count: 1, reposts_count: 0 },
          { id: '2', media_type: 'VIDEO', media_url: 'https://cdn.example/v.mp4', thumbnail_url: 'https://cdn.example/v.jpg', permalink: 'https://www.instagram.com/reel/B/', timestamp: '2027-01-01T09:00:00+0000', comments_count: 1 },
        ],
      },
    }));
    expect(await best(instagramChecks(fetch), { token: 'page___user' })).toEqual([
      { id: '1', text: 'Words', picture: 'https://cdn.example/p.jpg', at: AT, permalink: 'https://www.instagram.com/p/A/', files: true, numbers: [{ name: 'likes', count: 10 }, { name: 'comments', count: 2 }, { name: 'saves', count: 3 }, { name: 'shares', count: 1 }, { name: 'reposts', count: 0 }], rank: 16 },
      { id: '2', text: '', picture: 'https://cdn.example/v.jpg', at: AT, permalink: 'https://www.instagram.com/reel/B/', files: true, numbers: [{ name: 'comments', count: 1 }], rank: 1 },
    ]);
    expect(asked).toHaveLength(1);
    // the plain list does not hang on fields no real answer has confirmed
    await instagramChecks(fetch).recent!(account({ token: 'page___user' }));
    expect(asked[1].searchParams.get('fields')).not.toContain('saved_count');
  });

  it('Threads: a post whose numbers could not be read is named so, not "without numbers"', async () => {
    const list = { body: { data: [{ id: '1', text: 'a', media_type: 'TEXT_POST' }, { id: '2', text: 'b', media_type: 'TEXT_POST' }, { id: '3', text: 'c', media_type: 'TEXT_POST' }] } };
    const { fetch } = http((url) => (!url.pathname.endsWith('/insights') ? list : url.pathname.includes('/1/') ? { body: { data: [{ name: 'likes', values: [{ value: 2 }] }] } } : url.pathname.includes('/2/') ? { status: 429, body: { error: { code: 4 } } } : { body: { data: [] } }));
    expect((await best(threadsChecks(fetch))).map((p) => p.unread)).toEqual([undefined, true, undefined]);
  });

  it('Threads: one question per post; views are shown and do not count in the rank', async () => {
    const insights = (views: number) => ({ data: [['views', views], ['likes', 4], ['replies', 1], ['reposts', 0], ['quotes', 0]].map(([name, value]) => ({ name, values: [{ value }] })) });
    const { fetch, asked } = http((url) =>
      url.pathname.endsWith('/insights') ? { body: insights(50) } : { body: { data: [{ id: '1', text: 'Words', timestamp: '2027-01-01T09:00:00+0000', permalink: 'https://www.threads.com/@a/post/A', media_type: 'TEXT_POST' }, { id: '2', media_type: 'REPOST_FACADE' }] } },
    );
    expect(await best(threadsChecks(fetch))).toEqual([
      { id: '1', text: 'Words', picture: null, at: AT, permalink: 'https://www.threads.com/@a/post/A', files: false, numbers: [{ name: 'views', count: 50 }, { name: 'likes', count: 4 }, { name: 'replies', count: 1 }, { name: 'reposts', count: 0 }, { name: 'quotes', count: 0 }], rank: 5 },
    ]);
    expect(asked.filter((u) => u.pathname.endsWith('/insights'))).toHaveLength(1);
  });

  it('Threads: with the setting off it is not offered, so nobody is told to reconnect for nothing; the plain list still works', async () => {
    vi.stubEnv('POSTONCE_THREADS_INSIGHTS', '');
    const { fetch } = http(() => ({ body: { data: [{ id: '1', text: 'Words', media_type: 'TEXT_POST' }] } }));
    const checks = threadsChecks(fetch);
    expect(checks.best).toBeUndefined();
    expect(await checks.recent!(account())).toHaveLength(1);
  });

  it('Threads: without the permission for numbers it says so, and the plain list still works', async () => {
    const { fetch } = http((url) =>
      url.pathname.endsWith('/insights') ? { status: 403, body: { error: { code: 10, message: 'secret detail' } } } : { body: { data: [{ id: '1', text: 'Words', media_type: 'TEXT_POST' }] } },
    );
    const checks = threadsChecks(fetch);
    const refused = await best(checks).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(NumbersNotAllowed);
    // that would renew a token that is good
    expect(refused).not.toBeInstanceOf(TokenRejected);
    expect(await checks.recent!(account())).toHaveLength(1);
  });

  it('a platform that refuses the list is an error, not an account without posts', async () => {
    const down = http(() => ({ status: 503, body: {} })).fetch;
    for (const checks of [mastodonChecks(down, () => 'https://m.example'), blueskyChecks(down), facebookChecks(down), instagramChecks(down), threadsChecks(down)]) {
      await expect(best(checks)).rejects.toThrow(/did not list the posts \(503\)/);
    }
  });
});
