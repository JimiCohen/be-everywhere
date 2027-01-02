import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@temporalio/activity';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';
import { BadBody, RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { DiscordProvider } from '@gitroom/nestjs-libraries/integrations/social/discord.provider';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { TiktokBusinessProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.business.provider';
import { TiktokProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.provider';
import { socialIntegrationList } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { withHeartbeat } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import { LemmyProvider } from '@gitroom/nestjs-libraries/integrations/social/lemmy.provider';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import TelegramBot from 'node-telegram-bot-api';
import { BskyAgent } from '@atproto/api';
import { XRPCError } from '@atproto/xrpc';
import { AuthService } from '@gitroom/helpers/auth/auth.service';

/**
 * D-080 (AR-2.3): PostOnce writes an upstream `Post` row for every target it publishes. Upstream's
 * calendar, "post now", public API and missed-posts sweep can all start upstream's post workflow
 * for any row, DRAFT or not. These tests prove that workflow never sends a PostOnce row: every
 * version loads its posts through `getPost` or `getPostsList` before publishing, and both treat
 * a PostOnce row as absent.
 */

const PREPARE_ONLY = ['bluesky', 'instagram', 'instagram-standalone', 'linkedin', 'linkedin-page', 'mastodon', 'pinterest', 'reddit', 'threads', 'x', 'youtube'];
const OWNED = 'post_owned_by_postonce';
const row = (id: string) => ({ id, state: 'QUEUE', deletedAt: null, parentPostId: null, intervalInDays: null, publishDate: new Date() });

function activity() {
  const stateChanges: string[] = [];
  const postService = {
    getPostById: async (id: string) => row(id),
    getPostsRecursively: async (id: string) => [row(id)],
    changeState: async (id: string) => {
      stateChanges.push(id);
    },
  };
  const postOnce = { ownsUpstreamPost: async (id: string) => id === OWNED };
  // D-169: what leaves an activity is encrypted; not what this test looks at
  const integrationService = { encryptTokens: (integration: unknown) => integration };
  const a = new PostActivity(
    postService as never,
    null as never,
    null as never,
    integrationService as never,
    null as never,
    null as never,
    null as never,
    null as never,
    postOnce as never
  );
  return { a, stateChanges };
}

describe('D-080 upstream workflows never publish a PostOnce row', () => {
  it('getPost treats a PostOnce row as missing, even when the calendar queued it', async () => {
    const { a } = activity();
    expect(await a.getPost('org', OWNED)).toBe(false);
    expect(await a.getPost('org', 'post_upstream')).toMatchObject({ id: 'post_upstream' });
  });

  it('getPostsList returns nothing to publish for a PostOnce row', async () => {
    const { a } = activity();
    expect(await a.getPostsList('org', OWNED)).toEqual([]);
    expect(await a.getPostsList('org', 'post_upstream')).toHaveLength(1);
  });

  it('a stopped workflow does not mark the PostOnce row as failed or published', async () => {
    const { a, stateChanges } = activity();
    await a.changeState(OWNED, 'ERROR', 'No Post');
    await a.changeState('post_upstream', 'ERROR', 'No Post');
    expect(stateChanges).toEqual(['post_upstream']);
  });

  it('every post workflow version loads its posts through the guarded activities before publishing', () => {
    const dir = resolve(__dirname, '../../../../../apps/orchestrator/src/workflows');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith('.ts')) files.push(join(d, e.name));
      }
    };
    walk(dir);
    const publishing = files.filter((f) => /await postSocial(Pending)?\(/.test(readFileSync(f, 'utf8')));
    expect(publishing.length).toBeGreaterThan(5);
    for (const f of publishing) {
      const src = readFileSync(f, 'utf8');
      const load = Math.min(...['await getPost(', 'await getPostsList('].map((c) => src.indexOf(c)).filter((i) => i >= 0));
      const send = src.search(/await postSocial(Pending)?\(/);
      expect(Number.isFinite(load) && load < send, f).toBe(true);
      // the loaded list is what gets published: an empty list stops the workflow
      expect(src.includes('getPostsList('), f).toBe(true);
    }
  });
});

/** The workflow sends a comment again after every failure it does not know, up to five times; `bad_body` ends it. */
describe('D-214 a comment of the Calendar is not sent again when nobody knows whether it arrived', () => {
  const commenting = (over: { comment?: () => Promise<unknown>; prepare?: () => Promise<unknown>; suspended?: () => Promise<boolean> }) => {
    const sent: string[] = [];
    const a = new PostActivity(
      { updateTags: over.prepare ?? (async (_org: string, posts: unknown) => posts), updateMedia: async () => [] } as never,
      null as never,
      { getSocialIntegration: () => ({ editor: 'normal', comment: async (_id: string, postId: string) => (sent.push(postId), over.comment ? over.comment() : [{ id: 'c1' }]) }) } as never,
      { decryptTokens: async (integration: unknown) => integration } as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      { isSuspended: over.suspended ?? (async () => false) } as never
    );
    const channel = { organizationId: 'org', internalId: 'i', token: 'secret-token', providerIdentifier: 'mastodon' };
    const end = a.postComment('p1', undefined, channel as never, [{ id: 'c1', content: 'A comment', settings: '{}', image: '[]' }] as never).catch((err) => err);
    return { sent, end };
  };
  const dropped = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

  it('D-214 a dropped connection ends it, and the person is told to look first', async () => {
    for (const err of [dropped('ECONNRESET'), dropped('UND_ERR_HEADERS_TIMEOUT'), new SyntaxError('Unexpected end of JSON input'), 'odd']) {
      const { end, sent } = commenting({ comment: () => Promise.reject(err) });
      expect(await end).toMatchObject({ type: 'bad_body', message: expect.stringMatching(/The comment may be live, so look there/) });
      expect(JSON.stringify(await end)).not.toContain('secret-token');
      expect(sent).toEqual(['p1']);
    }
  });

  it('D-214 what the platform said itself stays as it is: a refusal, and a login that has to be renewed', async () => {
    for (const err of [new BadBody('mastodon', '{}', '{}', 'Too long'), new RefreshToken('mastodon', '{}', '{}', 'Expired')]) {
      expect(await commenting({ comment: () => Promise.reject(err) }).end).toBe(err);
    }
  });

  it('D-214 trouble before the platform is asked may be tried again: nothing was sent', async () => {
    const away = new Error('database away');
    const { end, sent } = commenting({ prepare: () => Promise.reject(away) });
    expect(await end).toBe(away);
    expect(sent).toEqual([]);
  });

  it('D-194 a comment of a suspended workspace is not sent, also when that cannot be read', async () => {
    for (const suspended of [async () => true, async () => Promise.reject(new Error('database away'))]) {
      const { end, sent } = commenting({ suspended });
      expect(await end).toBeInstanceOf(Error);
      expect(sent).toEqual([]);
    }
  });

  it('D-214 a comment that goes well gives its answer', async () => {
    expect(await commenting({}).end).toEqual([{ id: 'c1' }]);
  });
});

/** The same for the post itself, on a platform that posts in one step: the workflow would repeat it up to five times. */
describe('D-216 a post of the Calendar is not sent again when nobody knows whether it arrived', () => {
  afterEach(() => vi.unstubAllGlobals());

  const posting = (provider: unknown, over: { settings?: unknown; media?: unknown[]; allowPending?: boolean; prepare?: () => Promise<unknown> } = {}) => {
    const a = new PostActivity(
      { updateTags: over.prepare ?? (async (_org: string, posts: unknown) => posts), updateMedia: async () => over.media ?? [] } as never,
      null as never,
      { getSocialIntegration: () => provider } as never,
      { decryptTokens: async (integration: unknown) => integration } as never,
      null as never,
      null as never,
      null as never,
      { client: { getRawClient: () => ({ workflow: { start: async () => undefined } }) } } as never,
      null as never,
      { isSuspended: async () => false } as never
    );
    const channel = { organizationId: 'org', internalId: 'i', token: 'secret-token', providerIdentifier: 'one-step' };
    const posts = [{ id: 'p1', content: 'A post', settings: JSON.stringify(over.settings ?? {}), image: '[]' }];
    return (over.allowPending === false ? a.postSocial(channel as never, posts as never) : a.postSocialPending(channel as never, posts as never)).catch((err) => err);
  };
  const dropped = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  const unsure = { type: 'bad_body', message: expect.stringMatching(/The post may be live, so look there/) };

  it('D-216 Telegram: a message, and a second group of pictures after the first went out', async () => {
    const lost = Object.assign(new Error('EFATAL: Error: socket hang up'), { code: 'EFATAL' });
    const message = vi.spyOn(TelegramBot.prototype, 'sendMessage').mockRejectedValue(lost);
    const end = await posting(new TelegramProvider());
    expect(end).toMatchObject(unsure);
    expect(JSON.stringify(end)).not.toContain('secret-token');
    expect(message).toHaveBeenCalledTimes(1);

    const group = vi.spyOn(TelegramBot.prototype, 'sendMediaGroup').mockResolvedValueOnce([{ message_id: 1 }] as never).mockRejectedValueOnce(lost);
    expect(await posting(new TelegramProvider(), { media: Array.from({ length: 11 }, (_, i) => ({ id: `${i}`, path: `https://files.example/${i}.png` })) })).toMatchObject(unsure);
    expect(group).toHaveBeenCalledTimes(2);
    message.mockRestore();
    group.mockRestore();
  });

  it('D-216 Discord', async () => {
    const post = vi.fn(() => Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })));
    const provider = Object.assign(new DiscordProvider(), { assertChannelInGuild: async () => undefined, getSsrfSafeAxios: () => ({ post }) });
    expect(await posting(provider, { settings: { channel: 'c' } })).toMatchObject(unsure);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('D-216 Lemmy: the post is in the first community and the connection drops at the second', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ post_view: { post: { id: 1 } } }))).mockRejectedValueOnce(dropped);
    vi.stubGlobal('fetch', fetch);
    const provider = Object.assign(new LemmyProvider(), { getJwtAndService: async () => ({ jwt: 'j', service: 'https://lemmy.example' }) });
    expect(await posting(provider, { settings: { subreddit: [{ value: { id: '1', title: 'a' } }, { value: { id: '2', title: 'a' } }] } })).toMatchObject(unsure);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('D-216 also for the workflows from before the posting in steps, which call `post` of every platform', async () => {
    const provider = { editor: 'normal', post: () => Promise.reject(dropped), postPending: async () => [] };
    expect(await posting(provider, { allowPending: false })).toMatchObject(unsure);
  });

  it('D-216 a refusal, a login to renew, and trouble before the platform stay as they are', async () => {
    for (const err of [new BadBody('one-step', '{}', '{}', 'Too long'), new RefreshToken('one-step', '{}', '{}', 'Expired')]) {
      expect(await posting({ editor: 'normal', post: () => Promise.reject(err) })).toBe(err);
    }
    const away = new Error('database away');
    const post = vi.fn();
    expect(await posting({ editor: 'normal', post }, { prepare: () => Promise.reject(away) })).toBe(away);
    expect(post).not.toHaveBeenCalled();
  });

  it('D-216 a platform that posts in steps is left to its own memory, and a post that goes well gives its answer', async () => {
    expect(await posting({ editor: 'normal', postPending: () => Promise.reject(dropped) })).toBe(dropped);
    expect(await posting({ editor: 'normal', post: async () => [{ id: 'p1' }] })).toEqual([{ id: 'p1' }]);
  });

  it('D-217 a platform whose first step already publishes is not asked twice either', async () => {
    expect(await posting({ editor: 'normal', publishesInPending: true, postPending: () => Promise.reject(dropped) })).toMatchObject(unsure);
  });

  it.each([
    ['a text', /\/feed\?/, []],
    ['a video', /\/videos\?/, [{ id: 'm', path: 'https://files.example/a.mp4' }]],
  ])('D-217 Facebook: the connection drops on %s', async (_what, publishing, media) => {
    const fetch = vi.fn().mockRejectedValue(dropped);
    vi.stubGlobal('fetch', fetch);
    expect(await posting(new FacebookProvider(), { media })).toMatchObject(unsure);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([expect.stringMatching(publishing)]);
  });

  it('D-217 TikTok for business: the connection drops on the video', async () => {
    const fetch = vi.fn().mockRejectedValue(dropped);
    vi.stubGlobal('fetch', fetch);
    expect(await posting(new TiktokBusinessProvider(), { media: [{ id: 'm', path: 'https://files.example/a.mp4' }] })).toMatchObject(unsure);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('D-217 TikTok: the connection drops when the pictures are handed over', async () => {
    const fetch = vi.fn().mockRejectedValue(dropped);
    vi.stubGlobal('fetch', fetch);
    expect(await posting(new TiktokProvider(), { media: [{ id: 'm', path: 'https://files.example/a.jpg' }] })).toMatchObject(unsure);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('D-217 which platforms publish in their first step is written down for each one', () => {
    const inSteps = (socialIntegrationList as { identifier: string; postPending?: unknown; publishesInPending?: boolean }[]).filter((p) => p.postPending);
    expect(inSteps.filter((p) => p.publishesInPending).map((p) => p.identifier).sort()).toEqual(['facebook', 'tiktok', 'tiktok-business']);
    // read line by line: these only upload or prepare there, the post is made in finalizePost
    expect(inSteps.filter((p) => !p.publishesInPending).map((p) => p.identifier).sort()).toEqual(PREPARE_ONLY);
  });
});

describe('D-217 a worker that dies right after it began is not read as one that never began', () => {
  afterEach(() => vi.restoreAllMocks());

  it('D-217 the activities that publish say so on entry, the others stay as they were', async () => {
    const heartbeat = vi.fn();
    vi.spyOn(Context, 'current').mockReturnValue({ info: { activityType: 'postSocialPending' }, heartbeat } as never);
    const seen: number[] = [];
    await withHeartbeat(async () => seen.push(heartbeat.mock.calls.length));
    await withHeartbeat(async () => seen.push(heartbeat.mock.calls.length), true);
    expect(seen).toEqual([0, 1]);
    // without details the workflow would still think that it never began
    expect(heartbeat).toHaveBeenCalledWith('postSocialPending: entered');
  });

  it('D-217 a heartbeat that fails does not fail the post', async () => {
    vi.spyOn(Context, 'current').mockImplementation(() => {
      throw new Error('not in an activity');
    });
    expect(await withHeartbeat(async () => 'posted', true)).toBe('posted');
  });

  it('D-217 the post, its comments and the last step all do', () => {
    const source = readFileSync(join(__dirname, '../../../../../apps/orchestrator/src/activities/post.activity.ts'), 'utf8');
    expect(source.match(/withHeartbeat\(/g)).toHaveLength(3);
    expect(source.match(/PUBLISHES\s*\)/g)).toHaveLength(3);
  });
});

/** Reposts and comments that go out by themselves after a post: the real activity, service and provider, only the platform is a stand-in. */
describe('D-219 an automatic repost or comment goes out once, and the owner is told when nobody knows whether it arrived', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const dropped = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  const channel = (providerIdentifier: string) => ({ id: 'ch', name: '<b>Trees</b>', organizationId: 'org', internalId: 'i', token: 'secret-token', providerIdentifier, customInstanceDetails: 'made-up' });
  const LIKES = [{ name: 'likesAmount', value: '1' }, { name: 'post', value: 'More' }];

  const world = (name: string, method: string, over: Record<string, unknown> = {}) => {
    const provider = Object.assign(Object.create((socialIntegrationList as { identifier: string }[]).find((p) => p.identifier === name)!), over);
    const told: unknown[][] = [];
    const state = vi.fn();
    const manager = { getSocialIntegration: () => provider, getInternalPlugs: () => ({ internalPlugs: [{ identifier: 'plug', methodName: method }] }) };
    const service = Object.assign(Object.create(IntegrationService.prototype), {
      _integrationRepository: { getIntegrationById: async () => channel(name), getPlug: async () => ({ organizationId: 'org', plugFunction: method, data: JSON.stringify(LIKES), integration: channel(name) }) },
      _integrationManager: manager,
      _notificationService: { inAppNotification: async (...args: unknown[]) => void told.push(args) },
    });
    const a = new PostActivity({ changeState: state } as never, null as never, manager as never, service, null as never, null as never, null as never, null as never, { ownsUpstreamPost: async () => false } as never, null as never);
    return { a, told, state };
  };

  /** What the frozen workflow does around one run: Temporal up to 3 times unless the error says no, and that up to 5 times unless it is a `bad_body`. */
  const run = async (activity: () => Promise<unknown>) => {
    for (let i = 0; i < 5; i++) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          return { done: await activity() };
        } catch (err) {
          const { nonRetryable, type } = err as { nonRetryable?: boolean; type?: string };
          if (type === 'bad_body') return { err: err as Error };
          if (nonRetryable) break;
        }
      }
    }
    return { err: new Error('gave up') };
  };
  const internal = (a: PostActivity) => run(() => a.processInternalPlug({ post: 'urn:li:share:1', originalIntegration: 'o', integration: 'ch', plugName: 'plug', orgId: 'org', delay: 0, information: { comment: 'More' } }));
  /** An action that waits for likes is looked at three times, six hours apart, until one look says it is done. */
  const byLikes = async (a: PostActivity) => {
    for (let currentRun = 1; currentRun <= 3; currentRun++) {
      const { done } = await run(() => a.processPlug({ plugId: 'p', postId: 'urn:li:share:1', delay: 0, totalRuns: 3, currentRun }));
      if (done) return;
    }
  };
  const settle = async (end: Promise<unknown>) => {
    await vi.runAllTimersAsync();
    return end;
  };
  const owner = (told: unknown[][]) => {
    expect(told).toHaveLength(1);
    const [org, subject, message, email] = told[0];
    expect([org, email]).toEqual(['org', true]);
    expect(subject).toMatch(/may be live/);
    expect(message).toMatch(/Trees.*may be live.*[Ll]ook there/);
    expect(message).toMatch(/The post itself is not affected/);
    // D-220: the same text is sent as an email in HTML
    expect(`${subject}${message}`).not.toMatch(/[<>]/);
    expect(JSON.stringify(told)).not.toContain('secret-token');
  };

  const linkedin = (publishing: RegExp, answer: () => Promise<Response>) => {
    const sent = vi.fn(answer);
    vi.stubGlobal('fetch', async (url: string, options: { method?: string }) => (options?.method === 'POST' && publishing.test(String(url)) ? sent() : new Response(JSON.stringify({ likesSummary: { totalLikes: 5 } }))));
    return sent;
  };

  it.each([
    ['linkedin', 'repostPostUsers', /rest\/posts$/, internal],
    ['linkedin', 'addComment', /comments$/, internal],
    ['linkedin-page', 'autoRepostPost', /rest\/posts$/, byLikes],
    ['linkedin-page', 'autoPlugPost', /comments$/, byLikes],
  ] as const)('D-219 %s %s: a dropped connection and a server error', async (name, method, publishing, start) => {
    for (const trouble of [() => Promise.reject(dropped()), async () => new Response('{}', { status: 500 })]) {
      const sent = linkedin(publishing, trouble);
      const { a, told, state } = world(name, method);
      await settle(start(a));
      expect(sent).toHaveBeenCalledTimes(1);
      owner(told);
      // the post that it belongs to keeps its state
      expect(state).not.toHaveBeenCalled();
    }
  });

  const x = (over: Record<string, unknown>) => ({ v2: { me: async () => ({ data: { id: 'i' } }), tweetLikedBy: async () => ({ meta: { result_count: 5 } }), ...over } });
  it.each([
    ['repostPostUsers', 'retweet', internal],
    ['autoRepostPost', 'retweet', byLikes],
    ['autoPlugPost', 'tweet', byLikes],
  ] as const)('D-219 x %s: a dropped connection and a server error', async (method, call, start) => {
    for (const trouble of [Object.assign(new Error('Request failed'), { type: 'request' }), Object.assign(new Error('Request failed with code 503'), { code: 503 })]) {
      const sent = vi.fn(() => Promise.reject(trouble));
      const { a, told } = world('x', method, { getClient: async () => x({ [call]: sent }) });
      await settle(start(a));
      expect(sent).toHaveBeenCalledTimes(1);
      owner(told);
    }
  });

  it.each([
    ['autoRepostPost', 'repost'],
    ['autoPlugPost', 'post'],
  ] as const)('D-219 bluesky %s: a dropped connection and a server error', async (method, call) => {
    vi.spyOn(AuthService, 'fixedDecryption').mockReturnValue(JSON.stringify({ service: 'https://bsky.example', identifier: 'a', password: 'made-up' }));
    // the client puts this one on each agent, not on the class
    vi.spyOn(BskyAgent.prototype, 'login').mockImplementation(async function (this: BskyAgent) {
      Object.defineProperty(this, 'getPostThread', { value: async () => ({ data: { thread: { post: { likeCount: 5, uri: 'u', cid: 'c' } } } }) });
      return {} as never;
    });
    for (const trouble of [XRPCError.from(dropped()), new XRPCError(502, undefined, 'Bad Gateway')]) {
      const sent = vi.spyOn(BskyAgent.prototype, call).mockReset().mockRejectedValue(trouble);
      const { a, told } = world('bluesky', method);
      await settle(byLikes(a));
      expect(sent).toHaveBeenCalledTimes(1);
      owner(told);
    }
  });

  it('D-220 a platform that takes the call and stays silent: it ends well before Temporal starts the action again', async () => {
    const sent = vi.fn(() => new Promise(() => undefined));
    const { a, told } = world('x', 'repostPostUsers', { getClient: async () => x({ retweet: sent }) });
    const began = Date.now();
    let took = Infinity;
    void internal(a).then(() => (took = Date.now() - began));
    await vi.runAllTimersAsync();
    expect(sent).toHaveBeenCalledTimes(1);
    // the actions may take 10 minutes in every version of the workflow
    expect(took).toBeLessThanOrEqual(5 * 60_000);
    owner(told);
  });

  it('D-219 reading the likes may be repeated, and then it goes out once', async () => {
    const read = vi.fn().mockRejectedValueOnce(dropped()).mockRejectedValueOnce(dropped()).mockResolvedValue({ meta: { result_count: 5 } });
    const sent = vi.fn(async () => undefined);
    const { a, told } = world('x', 'autoRepostPost', { getClient: async () => x({ tweetLikedBy: read, retweet: sent }) });
    await settle(byLikes(a));
    expect(read).toHaveBeenCalledTimes(3);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(told).toEqual([]);
  });

  it('D-219 a clear refusal is none of this: nobody is told that it may be live, and a later look may try again', async () => {
    const sent = vi.fn(() => Promise.reject(Object.assign(new Error('You are not allowed to repost this'), { code: 403 })));
    const { a, told } = world('x', 'autoRepostPost', { getClient: async () => x({ retweet: sent }) });
    await settle(byLikes(a));
    expect(sent).toHaveBeenCalledTimes(3);
    expect(told).toEqual([]);
  });

  it('D-219 a notice that cannot be stored does not send it again', async () => {
    const sent = vi.fn(() => Promise.reject(dropped()));
    for (const [method, start] of [['repostPostUsers', internal], ['autoRepostPost', byLikes]] as const) {
      sent.mockClear();
      const { a, told } = world('x', method, { getClient: async () => x({ retweet: sent }) });
      told.push = () => {
        throw new Error('database away');
      };
      await settle(start(a));
      expect(sent).toHaveBeenCalledTimes(1);
    }
  });
});
