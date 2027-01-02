import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import TelegramBot from 'node-telegram-bot-api';

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = (file: string) => import(/* @vite-ignore */ file);

/**
 * D-217: a platform that posts in one step can make the post and then answer with a server error. Upstream's `fetch`
 * sent the same call again, up to three times. The platforms are the real providers, the server is a stand-in.
 */
type Provider = {
  identifier: string;
  postPending?: unknown;
  post: (id: string, token: string, posts: unknown[], integration: unknown) => Promise<unknown>;
  comment?: (id: string, postId: string, last: string | undefined, token: string, posts: unknown[], integration: unknown) => Promise<unknown>;
};
interface Case {
  /** the call that publishes */
  post: RegExp;
  comment?: RegExp;
  answer: unknown;
  /** the words of its error */
  says?: string;
  settings?: unknown;
  token?: string;
  media?: unknown[];
  /** what the provider reads or uploads before it publishes, which is not looked at here */
  before?: Record<string, unknown>;
}

const LEMMY = { getJwtAndService: async () => ({ jwt: 'j', service: 'https://lemmy.example' }) };
const TUMBLR = { response: { id_string: '1' } };
const CASES: Record<string, Case> = {
  devto: { post: /dev\.to\/api\/articles$/, answer: { id: 1, url: 'u' }, settings: { title: 't' } },
  discord: { post: /channels\/c\/messages$/, comment: /channels\/c2\/messages$/, answer: { id: '1' }, settings: { channel: 'c' }, before: { assertChannelInGuild: async () => undefined } },
  gmb: { post: /localPosts$/, answer: { name: 'accounts/1/locations/2/localPosts/3' } },
  hashnode: { post: /gql-beta/, answer: { data: { publishPost: { post: { id: '1', url: 'u' } } } }, settings: { title: 't', tags: [] } },
  kick: { post: /public\/v1\/chat$/, comment: /public\/v1\/chat$/, answer: { data: { message_id: '1', is_sent: true } } },
  lemmy: {
    post: /api\/v3\/post$/,
    comment: /api\/v3\/comment$/,
    answer: { post_view: { post: { id: 1 } }, comment_view: { comment: { id: 1 } } },
    settings: { subreddit: [{ value: { id: '1', title: 'a' } }] },
    before: LEMMY,
  },
  skool: { post: /skool\.com\/posts/, comment: /skool\.com\/posts/, answer: { id: '1', name: 'n' }, settings: { group: 'g', title: 't' }, before: { getCookies: () => ({ client_id: 'c', auth_token: 'a' }) } },
  tumblr: { post: /blog\/i\/posts$/, answer: TUMBLR },
  twitch: { post: /chat\/messages$/, comment: /chat\/messages$/, answer: { data: [{ message_id: '1', is_sent: true }] } },
  vk: { post: /wall\.post/, comment: /wall\.createComment/, answer: { response: { post_id: 1, comment_id: 1 } } },
  whop: { post: /forum_posts$/, comment: /forum_posts$/, answer: { id: '1' }, settings: { experience: 'e' } },
  wordpress: {
    post: /wp\/v2\/posts$/,
    answer: { id: 1, link: 'u' },
    settings: { type: 'posts', title: 't' },
    token: Buffer.from(JSON.stringify({ domain: 'https://blog.example', username: 'u', password: 'p' })).toString('base64'),
    before: { postTypes: async () => [{ id: 'posts' }] },
  },
};
/** These send with their own client, one time each: nothing of `fetch` or `runStreamedUpload` in `post` or `comment`. */
const SEND_ONCE = ['dribbble', 'medium', 'mewe', 'moltbook', 'nostr', 'slack', 'telegram', 'wrapcast'];
/** A campaign goes out when its status changes, and it can only be started once. */
const STARTED_ONCE = ['listmonk'];

const FOLDER = join(__dirname, '../../integrations/social');
let all: Provider[] = [];
beforeAll(async () => void (all = (await load('../../integrations/integration.manager')).socialIntegrationList), 120_000);
const channel = { profile: 'owner', providerIdentifier: 'one-step' };

describe('D-217 a post that was made and then answered with a server error is not made again', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A platform that counts the posts it made. `answers` are statuses, one for each call; after them it says yes. */
  const platform = (test: Case, publishing: RegExp, answers: number[]) => {
    const made: string[] = [];
    const answer = (url: string) => {
      if (/\/threads$/.test(url)) return { status: 200, body: { id: 'c2' } };
      if (!publishing.test(url)) throw new Error(`The stand-in does not know ${url}`);
      const status = answers.shift() ?? 200;
      // a 429 is a refusal, everything else made the post, whatever it says
      if (status !== 429) made.push(url);
      return { status, body: status === 200 ? test.answer : { message: test.says ?? 'Rate limit or trouble' } };
    };
    vi.stubGlobal('fetch', async (url: string) => {
      const { status, body } = answer(String(url));
      return new Response(JSON.stringify(body), { status });
    });
    const post = async (url: string) => {
      const { status, body } = answer(url);
      if (status !== 200) throw Object.assign(new Error('Request failed'), { response: { status, data: body } });
      return { data: body };
    };
    return { made, client: { ...test.before, getSsrfSafeAxios: () => ({ post }), mediaSize: async () => 1, mediaStream: async () => Buffer.from('x') } };
  };

  const send = async (name: string, kind: 'post' | 'comment', answers: number[], over: Partial<Case> = {}) => {
    const test = { ...CASES[name], ...over };
    const { made, client } = platform(test, test[kind]!, answers);
    const real = all.find((p) => p.identifier === name)!;
    const provider = Object.assign(Object.create(real), client) as Provider;
    const details = [{ id: 'p1', message: 'A post', settings: test.settings ?? {}, media: test.media ?? [] }];
    const token = test.token ?? 'token';
    const end = (kind === 'post' ? provider.post('i', token, details, channel) : provider.comment!('i', '1', undefined, token, details, channel)).then(
      (ok) => ({ ok }),
      (err) => ({ err })
    );
    await vi.runAllTimersAsync();
    return { end: (await end) as { ok?: unknown; err?: { type?: string; message?: string } }, made };
  };

  const kinds = Object.entries(CASES).flatMap(([name, c]) => [[name, 'post'] as const, ...(c.comment ? [[name, 'comment'] as const] : [])]);

  it.each(kinds)('D-217 %s, %s: one sending, and the person is told to look first', async (name, kind) => {
    for (const status of [500, 502, 503]) {
      const { end, made } = await send(name, kind, [status]);
      expect(made, `${status}`).toHaveLength(1);
      expect(end.err).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/may be live all the same, so look there/) });
    }
  });

  it.each(kinds)('D-217 %s, %s: a rate limit is still tried again, and an error after it is not', async (name, kind) => {
    const fine = await send(name, kind, [429]);
    expect(fine.end.ok).toBeTruthy();
    expect(fine.made).toHaveLength(1);
    for (const answers of [[429, 500], [429, 429, 429, 500]]) {
      const { end, made } = await send(name, kind, answers);
      expect(made).toHaveLength(1);
      expect(end.err).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/may be live all the same/) });
    }
  });

  it('D-217 Tumblr with a picture, which goes out another way', async () => {
    const media = [{ id: 'm', type: 'image', path: 'https://files.example/a.png' }];
    const { end, made } = await send('tumblr', 'post', [500], { media, before: { getImageDimensions: async () => ({ width: 1, height: 1 }) } });
    expect(made).toHaveLength(1);
    expect(end.err).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/may be live all the same/) });
  });

  it('D-217 whatever a server error says, it is no rate limit and no login to renew', async () => {
    for (const message of ['Rate limit', 'rate_limit_exceeded', 'Unauthorized', 'invalid_token']) {
      for (const [name, kind] of kinds) {
        const { end, made } = await send(name, kind, [500], { says: message });
        expect(made, `${name} ${message}`).toHaveLength(1);
        expect(end.err, `${name} ${message}`).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/may be live all the same/) });
      }
    }
  });

  it('D-217 TikTok, which publishes in its first step: one sending after a server error', async () => {
    for (const name of ['tiktok', 'tiktok-business']) {
      const fetch = vi.fn(async () => new Response('{"message":"Rate limit"}', { status: 500 }));
      vi.stubGlobal('fetch', fetch);
      const provider = all.find((p) => p.identifier === name) as unknown as { postPending: Provider['post'] };
      const end = provider.postPending('i', 'token', [{ id: 'p1', message: 'A post', settings: {}, media: [{ id: 'm', path: 'https://files.example/a.jpg' }] }], channel).catch((err) => err);
      await vi.runAllTimersAsync();
      expect(await end, name).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/may be live all the same/) });
      expect(fetch, name).toHaveBeenCalledTimes(1);
    }
  });

  it('D-217 every platform that posts in one step is looked at here', () => {
    const oneStep = all.filter((p) => !p.postPending).map((p) => p.identifier);
    expect(oneStep.sort()).toEqual([...Object.keys(CASES), ...SEND_ONCE, ...STARTED_ONCE].sort());
    for (const name of SEND_ONCE) {
      const provider = all.find((p) => p.identifier === name)!;
      expect(`${provider.post}${provider.comment ?? ''}`, name).not.toMatch(/this\.fetch\(|runStreamedUpload/);
    }
  });
});

describe('D-217 a clear refusal is told in the words of the platform, not as a post that may be live', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const post = (name: string, over: Record<string, unknown> = {}, media: unknown[] = []): Promise<any> =>
    (Object.assign(Object.create(all.find((p) => p.identifier === name)!), over) as Provider)
      .post('i', 'token', [{ id: 'p1', message: 'A post', settings: { channel: 'c', title: 't', group: 'g' }, media }], channel)
      .catch((err) => err);
  const axios = (status: number, data: unknown) => ({
    getSsrfSafeAxios: () => ({
      get: async () => ({ data: Buffer.from('x') }),
      post: async () => {
        if (status === 200) return { data };
        throw Object.assign(new Error('Request failed'), { response: { status, data } });
      },
    }),
  });
  const refusal = (words: RegExp) => ({ type: 'bad_body', message: expect.stringMatching(words) });
  const answers = (status: number, body: unknown) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
  const picture = [{ id: 'm', path: 'https://files.example/a.png' }];

  it('D-217 Slack', async () => {
    answers(200, { ok: false, error: 'ratelimited' });
    expect(await post('slack')).toMatchObject(refusal(/^ratelimited/));
    // Slack's own words for these two: a part of it may have succeeded before the error
    for (const error of ['internal_error', 'fatal_error']) {
      answers(200, { ok: false, error });
      expect((await post('slack')).type, error).not.toBe('bad_body');
    }
  });

  it('D-217 Telegram: 403 and 429, and what it says when a part is already out', async () => {
    const no = (error_code: number, description: string) => Object.assign(new Error('ETELEGRAM'), { code: 'ETELEGRAM', response: { body: { ok: false, error_code, description } } });
    const send = vi.spyOn(TelegramBot.prototype, 'sendMessage');
    send.mockRejectedValueOnce(no(403, 'Forbidden: bot was kicked from the channel chat'));
    expect(await post('telegram')).toMatchObject(refusal(/^Telegram rejected the post: bot was kicked from the channel chat$/));
    send.mockRejectedValueOnce(no(429, 'Too Many Requests: retry after 5'));
    expect(await post('telegram')).toMatchObject(refusal(/^Telegram rejected the post: Too Many Requests: retry after 5$/));
    const broken = no(502, 'Bad Gateway');
    send.mockRejectedValueOnce(broken);
    expect(await post('telegram')).toBe(broken);

    vi.spyOn(TelegramBot.prototype, 'sendMediaGroup').mockResolvedValueOnce([{ message_id: 1 }] as never).mockRejectedValueOnce(no(429, 'Too Many Requests: retry after 5'));
    const eleven = Array.from({ length: 11 }, (_, i) => ({ id: `${i}`, path: `https://files.example/${i}.png` }));
    expect(await post('telegram', {}, eleven)).toMatchObject(refusal(/^The first part of this post is live.*Telegram rejected the rest: Too Many Requests/));
  });

  it('D-217 MeWe and Medium: a refusal is one, a server error is not', async () => {
    answers(420, { message: 'Enhance Your Calm' });
    expect(await post('mewe')).toMatchObject(refusal(/rate limit/i));
    answers(422, { message: 'Text is too long' });
    expect(await post('mewe')).toMatchObject(refusal(/MeWe rejected the post/));
    answers(403, { errors: [{ message: 'User is not allowed to publish' }] });
    expect(await post('medium')).toMatchObject(refusal(/User is not allowed to publish/));
    answers(500, { message: 'Enhance Your Calm' });
    for (const name of ['mewe', 'medium']) expect((await post(name)).type, name).not.toBe('bad_body');
  });

  it('D-217 Moltbook and Dribbble', async () => {
    expect(await post('moltbook', axios(200, { success: false, error: 'No such submolt' }))).toMatchObject(refusal(/No such submolt/));
    expect(await post('moltbook', axios(429, { success: false, error: 'Slow down' }))).toMatchObject(refusal(/Slow down/));
    expect((await post('moltbook', axios(500, { success: false, error: 'Oops' }))).type).not.toBe('bad_body');
    expect(await post('dribbble', axios(429, { message: 'API rate limit exceeded' }), picture)).toMatchObject(refusal(/API rate limit exceeded/));
    expect((await post('dribbble', axios(500, {}), picture)).type).not.toBe('bad_body');
  });
});

/** The same inside one call of the platforms that post in steps, their comments, and what goes out by itself. */
describe('D-218 no publishing call is repeated after a server error, wherever it is', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const details = [{ id: 'p1', message: 'A post', settings: {}, media: [] }];
  const to = { ...channel, internalId: 'i', token: 'token' };
  const story = (kind: string) => ['token', { postType: 'story', items: [{ kind, mediaId: 'm' }], publishedCount: 0, lastPostId: '', attempting: 0, confirmed: true }, to];
  const plug = [to, 'post', { likesAmount: '1', post: 'More' }];
  const reply = [to, { id: 'c', postId: 'p', senderId: 's' }, 'Thanks'];
  const CALLS: [string, string, string, RegExp, unknown[]][] = [
    ['facebook', 'a photo story', 'finalizePost', /photo_stories/, story('photo')],
    ['facebook', 'a video story', 'finalizePost', /video_stories/, story('video')],
    ['facebook', 'an automatic reply', 'automationReply', /\/comments/, reply],
    ['instagram', 'an automatic reply', 'automationReply', /\/replies/, reply],
    ['pinterest', 'a pin', 'finalizePost', /v5\/pins$/, ['token', { message: 'm', settings: { board: 'b' }, imagePaths: ['https://files.example/a.png'], attempting: true, confirmed: true }, to]],
    ['reddit', 'a post', 'finalizePost', /api\/submit$/, ['token', { subreddits: [{ value: { subreddit: 'a', type: 'self', title: 't' } }], message: 'm', cursor: 0, results: [], armed: { sr: 'a' } }, to]],
    ['reddit', 'a comment', 'comment', /api\/comment$/, ['i', '1', undefined, 'token', details, to]],
    ['threads', 'a reply', 'comment', /threads_publish/, ['i', '1', undefined, 'token', details, to]],
    ['threads', 'an automatic reply', 'autoPlugPost', /threads_publish/, plug],
    ['linkedin', 'a repost', 'repostPostUsers', /rest\/posts$/, [to, to, 'post', {}]],
    ['linkedin-page', 'an automatic repost', 'autoRepostPost', /rest\/posts$/, plug],
    ['linkedin-page', 'an automatic comment', 'autoPlugPost', /\/comments$/, plug],
  ];
  // one answer for everything that is read or prepared before
  const before = { id: 'c', status: 'FINISHED', permalink: 'u', likesSummary: { totalLikes: 5 }, data: [{ name: 'likes', values: [{ value: 5 }] }] };
  const done = { id: '1', post_id: '1', json: { data: { id: '1', things: [{ data: { id: '1', permalink: '/u' } }] } } };

  const call = async ([name, , method, publishing, args]: (typeof CALLS)[number], answers: number[]) => {
    let made = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (!publishing.test(String(url))) return new Response(JSON.stringify(before));
      const status = answers.shift() ?? 200;
      if (status !== 429) made++;
      return new Response(JSON.stringify(status === 200 ? done : { message: 'Rate limit or trouble' }), { status });
    });
    const provider = all.find((p) => p.identifier === name) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const end = provider[method](...structuredClone(args)).then(
      (ok) => ({ ok, err: undefined }),
      (err) => ({ ok: undefined, err })
    );
    await vi.runAllTimersAsync();
    return { ...(await end), made };
  };

  it.each(CALLS)('D-218 %s, %s (%s)', async (...test) => {
    for (const status of [500, 503]) {
      const { err, made } = await call(test, [status]);
      expect(made).toBe(1);
      expect(err).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/may be live all the same, so look there/) });
    }
    const refused = await call(test, [429]);
    expect(refused.err).toBeUndefined();
    expect(refused.made).toBe(1);
  });

  const answering = async (name: string, method: string, args: unknown[], status: number, body: unknown) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
    const provider = all.find((p) => p.identifier === name) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const end = provider[method](...structuredClone(args)).catch((err) => err);
    await vi.runAllTimersAsync();
    return end;
  };

  it('D-220 Reddit refuses a comment with a 200: its own words, not "may be live"', async () => {
    const errors = [['THREAD_LOCKED', 'Comments are locked', 'parent']];
    expect(await answering('reddit', 'comment', ['i', '1', undefined, 'token', details, to], 200, { json: { errors } })).toMatchObject({ type: 'bad_body', message: 'Reddit rejected the comment: Comments are locked' });
  });

  it('D-220 Facebook refuses a later part of a story: it says first that a part is live', async () => {
    const part = (publishedCount: number) => ['token', { postType: 'story', items: [{ kind: 'photo', mediaId: 'm' }, { kind: 'photo', mediaId: 'n' }], publishedCount, lastPostId: '', attempting: publishedCount, confirmed: true }, to];
    for (const status of [400, 500]) {
      const first = await answering('facebook', 'finalizePost', part(0), status, { error: { message: 'No' } });
      const later = await answering('facebook', 'finalizePost', part(1), status, { error: { message: 'No' } });
      expect(first).toMatchObject({ type: 'bad_body', message: expect.not.stringMatching(/first part/) });
      expect(later).toMatchObject({ type: 'bad_body', message: `The first part of this story is live, look there before you post it again. ${(first as Error).message}` });
    }
  });

  /** Calls that send something and may be repeated, by the method they are in: nothing anyone can see is made twice. */
  const MAY_REPEAT: Record<string, string[]> = {
    // the AI label is set, not added; Meta takes one private reply for a comment
    facebook: ['postPending', 'postNonStory', 'markAsAiGenerated', 'automationDm'],
    instagram: ['postPending', 'finalizePost', 'automationDm'],
    linkedin: ['uploadPicture'],
    // the same Idempotency-Key gives back the same post
    mastodon: ['dynamicAuthenticate', 'finalizePost'],
    pinterest: ['postPending'],
    reddit: ['refreshToken', 'authenticate', 'uploadFileToReddit'],
    threads: ['createTextContent', 'createSingleMediaContent', 'createCarouselContent', 'finalizePost', 'autoPlugPost'],
    // for a video it opens the upload; the others are questions that TikTok takes as POST
    tiktok: ['postPending', 'checkPostStatus', 'missing', 'resolveReleaseId', 'releaseUrl'],
    'tiktok-business': [],
    x: ['describePicture'],
    youtube: ['postPending'],
  };

  it('D-218 a new call that sends something through the repeating `fetch` has to be looked at', () => {
    const ts = readdirSync(FOLDER).filter((file) => file.endsWith('.provider.ts'));
    const seen: Record<string, string[]> = {};
    for (const p of all.filter((one) => one.postPending)) {
      const file = ts.find((name) => new RegExp(`^  (override )?identifier = '${p.identifier}'`, 'm').test(readFileSync(join(FOLDER, name), 'utf8')))!;
      const lines = readFileSync(join(FOLDER, file), 'utf8').split('\n').filter((line) => !/^\s*\/\//.test(line));
      let method = '';
      lines.forEach((line, i) => {
        method = /^  (?:(?:private|protected|public|override|async|static) )*(\w+)(?:<.*>)?\(/.exec(line)?.[1] ?? method;
        if (!/this\.fetch\(/.test(line)) return;
        // up to the end of this call; options from elsewhere cannot be read here, so they count as sending
        const rest = lines.slice(i).join('\n').slice(line.indexOf('this.fetch(') + 'this.fetch'.length);
        let depth = 0;
        const end = [...rest].findIndex((c) => (depth += c === '(' ? 1 : c === ')' ? -1 : 0) === 0);
        const text = rest.slice(0, end);
        if (/method: '(POST|PUT|PATCH)'/.test(text) || /, options\b/.test(text)) (seen[p.identifier] ??= []).push(method);
      });
    }
    for (const [name, methods] of Object.entries(seen)) expect([...new Set(methods)].sort(), name).toEqual([...(MAY_REPEAT[name] ?? [])].sort());
  });

  it('D-219 every repost or comment that goes out by itself is sent through `sendOnce`', () => {
    const plugs = readdirSync(FOLDER)
      .filter((file) => file.endsWith('.provider.ts'))
      .flatMap((file) => readFileSync(join(FOLDER, file), 'utf8').split(/^  @(?:Post)?Plug\(/m).slice(1).map((text) => ({ file, text: text.split(/^  }$/m)[0] })));
    expect(plugs.length).toBeGreaterThan(9);
    expect(plugs.filter(({ text }) => !text.includes('this.sendOnce(')).map(({ file }) => file)).toEqual([]);
  });
});
