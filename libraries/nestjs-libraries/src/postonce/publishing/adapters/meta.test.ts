import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import { classifyThrown } from '../errors';
import { FakeClock, SchedulerHarness } from '../testing/harness';
import { MemoryPublishingStore, newTarget } from '../testing/memory.store';
import { facebookChecks } from './facebook.checks';
import { threadsChecks } from './threads.checks';
import { UpstreamPublishAdapter, type Http, type UpstreamGateway } from './upstream.adapter';
import { FakeFacebook, FakeThreads, PAGE_ID, THREADS_ID } from './testing/fake-meta';

// the waits of the providers and between two questions about a container
vi.mock('@gitroom/helpers/utils/timer', () => ({ timer: async () => undefined }));

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = async (path: string) => import(/* @vite-ignore */ path);

const DUE = new Date('2027-01-15T09:00:00.000Z');
const channel = { organizationId: 'org_1', integrationId: 'int_1' };
const PICTURE = 'https://files.example/uploads/2027/01/15/one.jpg';
const SECOND = 'https://files.example/uploads/2027/01/15/two.jpg';
const VIDEO = 'https://files.example/uploads/2027/01/15/video.mp4';
const CAPTION = 'Planting day in Kenya';

/** The real provider and the real gateway, with a stand-in platform behind `fetch` and rows in memory. */
async function setup<T extends FakeFacebook | FakeThreads>(platform: T, opts: { files?: string[]; caption?: string; alt?: string } = {}) {
  const facebook = platform instanceof FakeFacebook;
  vi.stubGlobal('fetch', platform.fetch);
  const provider = facebook
    ? new (await load('../../../integrations/social/facebook.provider')).FacebookProvider()
    : new (await load('../../../integrations/social/threads.provider')).ThreadsProvider();
  const { UpstreamGatewayService } = await load('./upstream.gateway');
  const post = { id: 'post_t1', content: opts.caption ?? CAPTION, image: JSON.stringify((opts.files ?? []).map((path) => ({ path, ...(opts.alt ? { alt: opts.alt } : {}) }))), settings: '{}', deletedAt: null };
  const row = { id: 'int_1', internalId: facebook ? PAGE_ID : THREADS_ID, profile: 'owner.handle', token: 'page-token-1', refreshToken: '', providerIdentifier: provider.identifier, disabled: false, deletedAt: null };
  const refresh = vi.fn(async () => false);
  const gateway: UpstreamGateway = new UpstreamGatewayService(
    { publishSource: async () => ({ createdAt: new Date(DUE.getTime() - 3_600_000), post }) },
    { getIntegrationById: async () => ({ ...row }) },
    { getSocialIntegration: () => provider },
    { updateMedia: async (_id: string, list: unknown[]) => list },
    { refresh },
  );
  const http = platform.fetch as unknown as Http;
  const adapter = new UpstreamPublishAdapter(facebook ? facebookChecks(http) : threadsChecks(http), gateway);
  const store = new MemoryPublishingStore();
  const clock = new FakeClock(DUE);
  platform.clock = clock.get;
  const h = new SchedulerHarness(store, new AdapterRegistry([adapter]), clock);
  store.add(newTarget({ id: 't1', postId: 'post_t1', integrationId: 'int_1', platform: provider.identifier, dueAt: DUE, approvalStatus: 'approved', approvedContentHash: approvalHash(approvedContentOf(post)) }));
  const go = async () => {
    await h.tick();
    await vi.waitFor(() => expect(h.running.size).toBe(0));
  };
  return { platform, row, adapter, store, clock, h, go, refresh, target: () => store.targets.get('t1')!, alert: () => store.alerts.map((a) => JSON.stringify(a)).join(' ') };
}

/** The platform makes the post, answers 500 ("token expired", unless told otherwise) and takes the token no more. */
async function deadToken<T extends FakeFacebook | FakeThreads>(platform: T, count: (p: T) => number, after: FakeThreads['after'] = ['Error validating access token: Session has expired', 190, 463]) {
  const s = await setup(platform);
  platform.publish = 'error_after';
  platform.after = after;
  platform.diesAfter = true;
  await s.go();
  expect(count(platform)).toBe(1);
  expect(s.target().state).toBe('needs_attention');
  expect(s.store.attempts[0].outcome).toBe('unknown');
  expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
  platform.publish = 'answer';
  s.row.token = platform.token;
  s.clock.advance(60_000);
  await s.h.engine.retry('org_1', 't1', 'owner');
  await s.go();
  await s.h.tick();
  expect(count(platform)).toBe(1);
  expect(s.target().state).toBe('verified');
}

beforeAll(async () => {
  await load('../../../integrations/social/facebook.provider');
  await load('../../../integrations/social/threads.provider');
  await load('./upstream.gateway');
}, 120000);
beforeEach(() => {
  for (const how of ['log', 'warn', 'error'] as const) vi.spyOn(console, how).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('D-203 Facebook Page publisher, against a stand-in Facebook', () => {
  const FEED = `/${PAGE_ID}/feed`;
  const VIDEOS = `/${PAGE_ID}/videos`;

  it('the reads use the same version of the API as the provider', async () => {
    const [{ META_GRAPH_API_VERSION }, { GRAPH }] = await Promise.all([load('../../../integrations/social/facebook.provider'), load('./meta')]);
    expect(GRAPH).toBe(`https://graph.facebook.com/${META_GRAPH_API_VERSION}`);
  });

  it.each([
    ['text', [], []],
    ['a picture', [PICTURE], [PICTURE]],
    ['several pictures', [PICTURE, SECOND], [PICTURE, SECOND]],
  ])('AR-2.10 %s goes out once and its link is fetched', async (_name, files, photos) => {
    const s = await setup(new FakeFacebook(), { files });
    await s.go();
    await s.h.tick();
    expect(s.platform.posts).toHaveLength(1);
    expect(s.platform.posts[0]).toMatchObject({ message: CAPTION, photos });
    expect(s.target()).toMatchObject({ state: 'verified', permalink: s.platform.posts[0].permalink_url });
  });

  it('AR-2.10 a video counts as live only when Facebook has finished it', async () => {
    const s = await setup(new FakeFacebook(), { files: [VIDEO] });
    s.platform.videoStatus = 'processing';
    await s.go();
    await s.h.tick();
    expect(s.target().state).toBe('published');
    s.platform.videoStatus = 'ready';
    s.clock.advance(60_000);
    await s.h.tick();
    expect(s.target()).toMatchObject({ state: 'verified', permalink: `https://www.facebook.com/reel/${s.platform.posts[0].video}/` });
    expect(s.platform.count(VIDEOS)).toBe(1);
  });

  it.each(['error_after', 'silent_after', 'drop'] as const)('AR-2.13 Facebook publishes and the answer is "%s": the call is not repeated, and the post is found', async (how) => {
    const s = await setup(new FakeFacebook());
    s.platform.publish = how;
    await s.go();
    await s.h.tick();
    expect(s.platform.count(FEED)).toBe(1);
    expect(s.platform.posts).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it.each([
    ['a code that is a refusal elsewhere', ['Invalid parameter', 100]],
    ['a video code', ['There was a problem uploading your video file', 6000, 1363047]],
    ['a refused token', ['Error validating access token', 190]],
  ] as [string, [string, number, number?]][])('AR-2.13 Facebook makes the post and answers 500 with %s: Retry gives still one post', async (_name, after) => {
    const s = await setup(new FakeFacebook());
    s.platform.publish = 'error_after';
    s.platform.after = after;
    s.platform.hidden = true;
    await s.go();
    expect(s.target().state).not.toBe('failed');
    s.platform.publish = 'answer';
    s.platform.hidden = false;
    await s.h.engine.retry('org_1', 't1', 'owner');
    s.clock.advance(10 * 60_000);
    await s.go();
    await s.h.tick();
    expect(s.platform.count(FEED)).toBe(1);
    expect(s.platform.posts).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-3.4 a 5xx and a token that is really dead: the person gets the reconnect button, and Retry finds the post', () => deadToken(new FakeFacebook(), (p) => p.posts.length));

  it('AR-2.13 a 500 that names the background is no reason to send the post again without it', async () => {
    const platform = new FakeFacebook();
    vi.stubGlobal('fetch', platform.fetch);
    const { FacebookProvider } = await load('../../../integrations/social/facebook.provider');
    platform.publish = 'error_after';
    platform.after = ['Invalid text_format_preset_id', 100];
    await expect(new FacebookProvider().post(PAGE_ID, 'page-token-1', [{ id: 'p', message: 'Hi', settings: { text_format_preset_id: '1' }, media: [] }])).rejects.toThrow();
    expect(platform.posts).toHaveLength(1);
  });

  it('AR-2.13 a 5xx keeps the sentence for its code and adds that the post may be live', async () => {
    const platform = new FakeFacebook();
    vi.stubGlobal('fetch', platform.fetch);
    const { FacebookProvider } = await load('../../../integrations/social/facebook.provider');
    const provider = new FacebookProvider();
    platform.publish = 'error_after';
    platform.after = ['Video too long', 6000, 1363047];
    const { value } = provider.handleErrors(JSON.stringify({ error: { error_subcode: 1363047 } }), 500);
    const said = await provider.post(PAGE_ID, 'page-token-1', [{ id: 'p', message: 'Hi', settings: {}, media: [] }]).catch((e: Error) => e.message);
    expect(said).toContain(value);
    expect(said).toMatch(/may be live.*before you post again/);
  });

  it('AR-2.13 pictures without words cannot be told apart later either, so Retry is not offered as a way out', async () => {
    const s = await setup(new FakeFacebook(), { files: [PICTURE], caption: '' });
    s.platform.publish = 'drop';
    await s.go();
    expect(s.target().state).toBe('needs_attention');
    expect(s.alert()).toMatch(/skip this post and write it again/);
    expect(s.alert()).not.toMatch(/if not, retry/);
  });

  it('AR-2.13 published, an error for an answer, and not to be seen at first: found before the next try, never sent twice', async () => {
    const s = await setup(new FakeFacebook());
    s.platform.publish = 'error_after';
    s.platform.hidden = true;
    await s.go();
    expect(s.target().state).toBe('scheduled');
    s.platform.publish = 'answer';
    s.clock.advance(4 * 60_000);
    await s.go();
    expect(s.platform.count(FEED)).toBe(1);
    s.platform.hidden = false;
    s.clock.advance(2 * 60_000);
    await s.go();
    await s.h.tick();
    expect(s.platform.posts).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.13 a video whose answer is lost is never sent again by itself: Facebook does not list Reels, so a person looks', async () => {
    const s = await setup(new FakeFacebook(), { files: [VIDEO] });
    s.platform.publish = 'error_after';
    await s.go();
    s.clock.advance(10 * 60_000);
    await s.go();
    expect(s.platform.count(VIDEOS)).toBe(1);
    expect(s.target().state).toBe('needs_attention');
    expect(s.alert()).toMatch(/Check your Facebook profile/);
  });

  it('AR-2.13 another post with the same words is never taken for a video that did not go out', async () => {
    const s = await setup(new FakeFacebook(), { files: [VIDEO] });
    s.platform.posts.push({ id: `${PAGE_ID}_1`, message: CAPTION, created_time: DUE.toISOString(), permalink_url: 'https://www.facebook.com/other', photos: [] });
    s.platform.publish = 'duplicate';
    await s.go();
    expect(s.target().state).toBe('needs_attention');
  });

  it('IG-7 the description of a picture goes with it', async () => {
    const s = await setup(new FakeFacebook(), { files: [PICTURE], alt: 'Young trees' });
    await s.go();
    expect(s.platform.photos[0].alt).toBe('Young trees');
  });

  it('AR-2.13 the calendar composer sends a post with a background again only when Facebook names the background', async () => {
    const platform = new FakeFacebook();
    vi.stubGlobal('fetch', platform.fetch);
    const { FacebookProvider } = await load('../../../integrations/social/facebook.provider');
    const post = () => new FacebookProvider().post(PAGE_ID, 'page-token-1', [{ id: 'p', message: 'Hi', settings: { text_format_preset_id: '1' }, media: [] }]);
    platform.publish = 'error_after';
    await expect(post()).rejects.toThrow();
    expect(platform.posts).toHaveLength(1);
  });

  it.each(['blocked', 'duplicate'] as const)('AR-2.13 "%s" is looked up, and if nothing is there a person decides', async (how) => {
    const s = await setup(new FakeFacebook());
    s.platform.publish = how;
    await s.go();
    s.clock.advance(10 * 60_000);
    await s.go();
    expect(s.platform.count(FEED)).toBe(1);
    expect(s.target().state).toBe('needs_attention');
  });

  it('AR-2.9 a plain refusal is told as such, without "it may still appear"', async () => {
    const s = await setup(new FakeFacebook());
    s.platform.publish = 'refused';
    await s.go();
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/Invalid parameter/);
    expect(s.alert()).not.toMatch(/may still appear/);
  });

  it('AR-2.9 trouble while the pictures are uploaded is no risk of a second post: it is tried again', async () => {
    const s = await setup(new FakeFacebook(), { files: [PICTURE] });
    s.platform.photoErrors = 1;
    await s.go();
    expect(s.target().state).toBe('scheduled');
    expect(s.store.attempts[0].outcome).toBe('transient');
    s.clock.advance(5 * 60_000);
    await s.go();
    expect(s.platform.posts).toHaveLength(1);
  });

  it('AR-3.4 a refused token asks for a reconnect, and nothing is sent', async () => {
    const s = await setup(new FakeFacebook());
    s.platform.token = 'changed';
    await s.go();
    expect(s.platform.posts).toHaveLength(0);
    expect(s.target().state).toBe('failed');
    expect(s.refresh).toHaveBeenCalled();
    expect(s.alert()).toMatch(/Reconnect your Facebook/);
  });

  it('AR-2.13 a page of posts that Facebook does not list newest first proves nothing', async () => {
    const s = await setup(new FakeFacebook());
    const at = (n: number) => new Date(DUE.getTime() - 86_400_000 - n * (n % 2 ? 1 : -1) * 60_000).toISOString();
    for (let i = 0; i < 101; i++) s.platform.posts.push({ id: `${PAGE_ID}_${i}`, message: `old ${i}`, created_time: at(i), permalink_url: 'https://www.facebook.com/x', photos: [] });
    const found = await s.adapter.lookup({ targetId: 't1', postId: 'post_t1', idempotencyKey: 'k', approvedContentHash: null, ...channel });
    expect(found).toMatchObject({ kind: 'not_found', certain: false });
  });
});

describe('D-203 Threads publisher, against a stand-in Threads', () => {
  const PUBLISH = `/${THREADS_ID}/threads_publish`;

  it.each([
    ['text', [], 'TEXT'],
    ['a picture', [PICTURE], 'IMAGE'],
    ['a video', [VIDEO], 'VIDEO'],
    ['several pictures', [PICTURE, SECOND], 'CAROUSEL'],
  ])('AR-2.10 %s goes out once and its link is fetched', async (_name, files, type) => {
    const s = await setup(new FakeThreads(), { files });
    await s.go();
    await s.h.tick();
    expect(s.platform.threads).toHaveLength(1);
    expect(s.platform.threads[0]).toMatchObject({ text: CAPTION, container: { media_type: type } });
    expect(s.target()).toMatchObject({ state: 'verified', permalink: s.platform.threads[0].permalink });
  });

  it('IG-7 the description of a picture goes with it', async () => {
    const s = await setup(new FakeThreads(), { files: [PICTURE], alt: 'Young trees' });
    await s.go();
    expect(s.platform.threads[0].container.alt_text).toBe('Young trees');
  });

  it.each(['error_after', 'silent_after', 'drop'] as const)('AR-2.13 Threads publishes and the answer is "%s": found, one post', async (how) => {
    const s = await setup(new FakeThreads());
    s.platform.publish = how;
    await s.go();
    s.clock.advance(60_000);
    await s.go();
    await s.h.tick();
    expect(s.platform.threads).toHaveLength(1);
    expect(s.target()).toMatchObject({ state: 'verified', permalink: s.platform.threads[0].permalink });
  });

  it('AR-2.13 published but not to be seen at first: no second post', async () => {
    const s = await setup(new FakeThreads());
    s.platform.publish = 'drop';
    s.platform.hidden = true;
    await s.go();
    expect(s.target().state).toBe('scheduled');
    s.platform.publish = 'answer';
    s.platform.hidden = false;
    s.clock.advance(6 * 60_000);
    await s.go();
    await s.h.tick();
    expect(s.platform.threads).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it.each(['gone', 'word'] as const)('AR-2.13 TH-3 the post is found when Threads keeps its topic tag apart (%s)', async (how) => {
    const s = await setup(new FakeThreads(), { caption: 'Planting day #Kenya' });
    s.platform.movesTag = how;
    s.platform.publish = 'drop';
    await s.go();
    await s.h.tick();
    expect(s.platform.threads).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.13 a picture without words is never matched with another one, now or later', async () => {
    const s = await setup(new FakeThreads(), { files: [PICTURE], caption: '' });
    s.platform.threads.push({ id: '551', text: '', timestamp: DUE.toISOString(), permalink: 'https://www.threads.com/@owner.handle/post/T1', container: {} });
    const found = await s.adapter.lookup({ targetId: 't1', postId: 'post_t1', idempotencyKey: 'k', approvedContentHash: null, ...channel });
    expect(found).toMatchObject({ kind: 'not_found', certain: false, never: true });
  });

  it('AR-2.9 trouble before the publish call is tried again and posts once', async () => {
    const s = await setup(new FakeThreads());
    s.platform.creationErrors = 1;
    await s.go();
    expect(s.target().state).toBe('scheduled');
    expect(s.store.attempts[0].outcome).toBe('transient');
    s.clock.advance(5 * 60_000);
    await s.go();
    expect(s.platform.threads).toHaveLength(1);
  });

  it('AR-3.4 a 5xx and a token that is really dead: the person gets the reconnect button, and Retry finds the post', () => deadToken(new FakeThreads(), (p) => p.threads.length));

  it('AR-2.13 a 500 that says nothing, and the repeated call is refused for its token: the first answer counts, one post', async () => {
    const platform = new FakeThreads();
    await deadToken(platform, (p) => p.threads.length, ['An unknown error occurred', 1]);
    expect(platform.calls.filter((c) => c.path.endsWith('/threads_publish'))).toHaveLength(2);
  }, 20_000);

  it('AR-2.13 only a server error stays with the failure of a repeated call: after a rate limit the refusal is told with its own status', async () => {
    const { ThreadsProvider } = await load('../../../integrations/social/threads.provider');
    const statusAfter = async (first: number) => {
      const answers = [new Response('{}', { status: first }), Response.json({ error: { message: 'Invalid parameter', code: 100 } }, { status: 400 })];
      vi.stubGlobal('fetch', async () => answers.shift());
      const failed = await new ThreadsProvider().fetchPublish('https://graph.threads.net/v1.0/1/threads_publish', { method: 'POST' }).catch((e: unknown) => e);
      expect(answers).toHaveLength(0);
      return classifyThrown(failed, 'Threads').raw.httpStatus;
    };
    expect(await statusAfter(429)).toBe(400);
    expect(await statusAfter(500)).toBe(500);
  });

  it('AR-2.13 a plain refusal, with or without a rate limit before it, ends the same way', async () => {
    const end = async (limited: boolean) => {
      const platform = new FakeThreads();
      const s = await setup(platform);
      platform.publish = 'refused';
      vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
        const answer = await platform.fetch(input, init);
        if (!limited || !String(input).includes('/threads_publish')) return answer;
        limited = false;
        return new Response('{}', { status: 429 });
      });
      await s.go();
      expect(platform.threads).toHaveLength(0);
      return [s.target().state, s.store.attempts[0].outcome];
    };
    expect(await end(true)).toEqual(await end(false));
  });

  it('AR-3.4 a refused token asks for a reconnect', async () => {
    const s = await setup(new FakeThreads());
    s.platform.token = 'changed';
    await s.go();
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/Reconnect your Threads account/);
  });

  it('the screen gets the account and what is left of the daily limit, and a used up limit is said on Check', async () => {
    const s = await setup(new FakeThreads());
    const posting = s.adapter.posting!;
    expect(await posting.options(channel)).toEqual({ available: true, options: { username: 'owner.handle', used: 3, limit: 250 } });
    expect((await posting.check(channel, {}, [])).issues).toEqual([]);
    s.platform.used = 250;
    expect((await posting.check(channel, {}, [])).issues).toEqual([expect.objectContaining({ severity: 'warn', message: expect.stringContaining('all 250 posts') })]);
  });
});

describe('D-209 the posts that are on the account, read only', () => {
  it('Threads: words, picture, time and link, newest first as Threads lists them; reposts are not own posts', async () => {
    const s = await setup(new FakeThreads());
    const at = '2027-01-14T09:00:00+0000';
    s.platform.threads.push(
      { id: '1', text: 'Words', timestamp: at, permalink: 'https://www.threads.com/@owner.handle/post/A', container: {}, media_type: 'TEXT_POST' },
      { id: '2', text: '', timestamp: at, permalink: 'https://www.threads.com/@owner.handle/post/B', container: {}, media_type: 'VIDEO', media_url: 'https://cdn.example/v.mp4', thumbnail_url: 'https://cdn.example/v.jpg' },
      { id: '3', text: 'Picture', timestamp: at, permalink: 'https://www.threads.com/@owner.handle/post/C', container: {}, media_type: 'IMAGE', media_url: 'https://cdn.example/p.jpg' },
      { id: '4', text: 'Theirs', timestamp: at, permalink: 'https://www.threads.com/@other/post/D', container: {}, media_type: 'REPOST_FACADE' },
    );
    expect(await s.adapter.recent!(channel)).toEqual([
      { id: '3', text: 'Picture', picture: 'https://cdn.example/p.jpg', at: '2027-01-14T09:00:00.000Z', permalink: 'https://www.threads.com/@owner.handle/post/C' },
      { id: '2', text: '', picture: 'https://cdn.example/v.jpg', at: '2027-01-14T09:00:00.000Z', permalink: 'https://www.threads.com/@owner.handle/post/B' },
      { id: '1', text: 'Words', picture: null, at: '2027-01-14T09:00:00.000Z', permalink: 'https://www.threads.com/@owner.handle/post/A' },
    ]);
    expect(s.platform.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('Facebook: the posts of the Page, with the picture Facebook shows for each', async () => {
    const s = await setup(new FakeFacebook());
    s.platform.posts.push({ id: `${PAGE_ID}_1`, message: 'Words', created_time: '2027-01-14T09:00:00+0000', permalink_url: 'https://www.facebook.com/1', photos: [], full_picture: 'https://cdn.example/p.jpg' });
    s.platform.posts.push({ id: `${PAGE_ID}_2`, created_time: '2027-01-14T10:00:00+0000', permalink_url: '/2', photos: [] });
    expect(await s.adapter.recent!(channel)).toEqual([
      { id: `${PAGE_ID}_2`, text: '', picture: null, at: '2027-01-14T10:00:00.000Z', permalink: 'https://www.facebook.com/2' },
      { id: `${PAGE_ID}_1`, text: 'Words', picture: 'https://cdn.example/p.jpg', at: '2027-01-14T09:00:00.000Z', permalink: 'https://www.facebook.com/1' },
    ]);
    expect(s.platform.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('AR-3.4 a refused token is renewed once, and else asks for a reconnect', async () => {
    for (const platform of [new FakeThreads(), new FakeFacebook()]) {
      const s = await setup<FakeThreads | FakeFacebook>(platform);
      platform.token = 'changed';
      // a look that nobody asked for leaves the login alone: a failed renewal would hold the posts (D-233)
      await expect(s.adapter.recent!(channel, false)).rejects.toMatchObject({ type: 'refresh_token' });
      expect(s.refresh).not.toHaveBeenCalled();
      await expect(s.adapter.recent!(channel)).rejects.toMatchObject({ type: 'refresh_token' });
      expect(s.refresh).toHaveBeenCalledTimes(1);
    }
  });
});
