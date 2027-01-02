import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import { FakeClock, SchedulerHarness } from '../testing/harness';
import { MemoryPublishingStore, newTarget } from '../testing/memory.store';
import { UpstreamPublishAdapter, type Http, type UpstreamGateway } from './upstream.adapter';
import { youtubeChecks } from './youtube.checks';
import { CHANNEL_ID, FakeYouTube } from './testing/fake-youtube';

// the waits between two questions about an upload
vi.mock('@gitroom/helpers/utils/timer', () => ({ timer: async () => undefined }));

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = async (path: string) => import(/* @vite-ignore */ path);

const DUE = new Date('2027-01-15T09:00:00.000Z');
const channel = { organizationId: 'org_1', integrationId: 'int_1' };
const SETTINGS = { title: 'Planting day', type: 'unlisted', selfDeclaredMadeForKids: 'no' };

/** The real provider and the real gateway, with a stand-in YouTube behind `fetch` and rows in memory. */
async function setup(settings: Record<string, unknown> = SETTINGS, over: Record<string, unknown> = {}) {
  const youtube = new FakeYouTube();
  vi.stubGlobal('fetch', youtube.fetch);
  const { YoutubeProvider } = await load('../../../integrations/social/youtube.provider');
  const { UpstreamGatewayService } = await load('./upstream.gateway');
  const provider = new YoutubeProvider();
  const post = { id: 'post_t1', content: 'Trees in Kenya', image: JSON.stringify([{ path: 'https://files.example/video.mp4' }]), settings: JSON.stringify(settings), deletedAt: null };
  const row = { id: 'int_1', internalId: CHANNEL_ID, profile: '@eco', token: 'google-token-1', refreshToken: 'r', providerIdentifier: 'youtube', disabled: false, deletedAt: null, ...over };
  const refresh = vi.fn(async () => false);
  const gateway: UpstreamGateway = new UpstreamGatewayService(
    { publishSource: async () => ({ createdAt: new Date(DUE.getTime() - 3_600_000), post }) },
    { getIntegrationById: async () => ({ ...row }) },
    { getSocialIntegration: () => provider },
    { updateMedia: async (_id: string, list: unknown[]) => list },
    { refresh },
  );
  const adapter = new UpstreamPublishAdapter(youtubeChecks(youtube.fetch as unknown as Http), gateway);
  const store = new MemoryPublishingStore();
  const clock = new FakeClock(DUE);
  youtube.clock = clock.get;
  const h = new SchedulerHarness(store, new AdapterRegistry([adapter]), clock);
  store.add(newTarget({ id: 't1', postId: 'post_t1', integrationId: 'int_1', platform: 'youtube', dueAt: DUE, approvalStatus: 'approved', approvedContentHash: approvalHash(approvedContentOf(post)) }));
  const go = async () => {
    await h.tick();
    await vi.waitFor(() => expect(h.running.size).toBe(0));
  };
  return { youtube, row, adapter, store, clock, h, go, target: () => store.targets.get('t1')!, alert: () => store.alerts.map((a) => JSON.stringify(a)).join(' ') };
}

beforeAll(async () => {
  await load('../../../integrations/social/youtube.provider');
  await load('./upstream.gateway');
}, 120000);
beforeEach(() => {
  for (const how of ['log', 'warn', 'error'] as const) vi.spyOn(console, how).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('D-204 YouTube publisher, against a stand-in YouTube', () => {
  it('AR-2.10 a video goes up once, with the choices made, and counts as live when YouTube has processed it', async () => {
    const s = await setup();
    s.youtube.uploadStatus = { uploadStatus: 'uploaded' };
    await s.go();
    await s.h.tick();
    expect(s.target().state).toBe('published');
    s.youtube.uploadStatus = { uploadStatus: 'processed' };
    s.clock.advance(60_000);
    await s.h.tick();
    expect(s.youtube.videos).toHaveLength(1);
    expect(s.youtube.videos[0]).toMatchObject({ snippet: { title: 'Planting day', description: 'Trees in Kenya' }, status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false } });
    expect(s.target()).toMatchObject({ state: 'verified', permalink: 'https://www.youtube.com/watch?v=vid1' });
  });

  it('AR-2.13 the answer to the last piece is lost: the upload itself says that the video is there', async () => {
    const s = await setup();
    s.youtube.last = 'drop';
    await s.go();
    await s.h.tick();
    expect(s.youtube.videos).toHaveLength(1);
    expect(s.youtube.sessions).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.9 trouble in the middle: the same upload goes on, no second one is started', async () => {
    const s = await setup();
    s.youtube.troubles = 2;
    await s.go();
    await s.h.tick();
    expect(s.youtube.sessions).toHaveLength(1);
    expect(s.youtube.videos).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.10 an upload the provider hands back halfway goes on under the same claim', async () => {
    const s = await setup();
    s.youtube.silent = 2;
    await s.go();
    await s.h.tick();
    expect(s.youtube.sessions).toHaveLength(1);
    expect(s.youtube.videos).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.10 an upload that needs a second round of 4 minutes finishes', async () => {
    const s = await setup();
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    s.youtube.onPiece = () => (now += 2.1 * 60_000);
    s.youtube.size = 28 * 1024 * 1024;
    await s.go();
    expect(s.youtube.sessions).toHaveLength(1);
    expect(s.youtube.videos).toHaveLength(1);
  });

  it('AR-2.9 an upload that is far too slow stops, says so, and is not started again by itself', async () => {
    const s = await setup();
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    s.youtube.onPiece = () => (now += 4.1 * 60_000);
    s.youtube.size = 80 * 1024 * 1024;
    await s.go();
    expect(s.youtube.videos).toHaveLength(0);
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/took too long/);
  });

  it('AR-2.9 Google refuses a piece: nothing was made, and the post says so instead of "cannot tell"', async () => {
    const s = await setup();
    s.youtube.refusesPieces = true;
    await s.go();
    expect(s.youtube.videos).toHaveLength(0);
    expect(s.target().state).toBe('failed');
  });

  it('AR-2.13 Google refuses the last piece and no longer answers about the upload: a person looks, nothing is claimed', async () => {
    const s = await setup();
    s.youtube.refusesPieces = true;
    s.youtube.onPiece = () => (s.youtube.forgets = true);
    await s.go();
    expect(s.target().state).toBe('needs_attention');
    expect(s.alert()).not.toMatch(/Nothing was posted/);
  });

  it('AR-2.13 YouTube has every byte and does not say that the video exists: a person looks, nothing is claimed or sent again', async () => {
    const s = await setup();
    s.youtube.stalls = true;
    await s.go();
    s.clock.advance(11 * 60_000);
    await s.go();
    expect(s.youtube.sessions).toHaveLength(1);
    expect(s.target().state).toBe('needs_attention');
    expect(s.alert()).not.toMatch(/Nothing was posted|took too long/);
  });

  it('AR-2.13 a video that exists and only waits for its thumbnail is never called "nothing was posted"', async () => {
    const { YoutubeProvider } = await load('../../../integrations/social/youtube.provider');
    const ready = { status: 'ready', pendingData: { videoId: 'vid1', thumbnail: 't' } };
    vi.spyOn(YoutubeProvider.prototype, 'checkPostStatus').mockImplementation(async () => ready);
    vi.spyOn(YoutubeProvider.prototype, 'finalizePost').mockImplementation(async () => {
      throw Object.assign(new Error('the thumbnail was refused'), { type: 'bad_body' });
    });
    const s = await setup();
    await s.go();
    expect(s.target().state).toBe('needs_attention');
    expect(s.alert()).not.toMatch(/Nothing was posted/);
  });

  it('D-204 a removed channel that was forgotten: retrying cannot help, so it is not advised', async () => {
    const s = await setup(SETTINGS, { deletedAt: new Date() });
    await s.go();
    expect(s.alert()).toMatch(/Skip this post, connect the channel again/);
    expect(s.alert()).not.toMatch(/then retry/);
  });

  it('AR-2.10 a video YouTube shows to other people than chosen is not reported as live', async () => {
    const s = await setup();
    s.youtube.uploadStatus = { uploadStatus: 'processed', privacyStatus: 'private' };
    await s.go();
    await s.h.tick();
    expect(s.target().state).toBe('needs_attention');
    expect(s.alert()).toMatch(/shows it as .{0,3}private/);
  });

  it('AR-2.13 the video of another post with the same words is never taken for this one', async () => {
    const s = await setup();
    s.youtube.videos.push({ id: 'other', snippet: { title: 'Planting day', description: 'Trees in Kenya' }, status: {}, publishedAt: DUE.toISOString() });
    s.store.add(newTarget({ id: 't0', postId: 'post_t0', integrationId: 'int_1', platform: 'youtube', dueAt: DUE, state: 'verified', externalId: 'other' }));
    s.youtube.last = 'drop';
    const send = s.youtube.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof send>) => {
      if (s.youtube.videos.length > 1) Object.assign(s.youtube, { forgets: true, videos: s.youtube.videos.slice(0, 1) });
      return send(...args);
    });
    await s.go();
    await s.go();
    expect(s.target().state).toBe('needs_attention');
  });

  it('AR-2.13 the upload no longer answers after the last piece: the video is looked for in the channel', async () => {
    const s = await setup();
    s.youtube.last = 'drop';
    const send = s.youtube.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof send>) => {
      if (s.youtube.videos.length) s.youtube.forgets = true;
      return send(...args);
    });
    await s.go();
    await s.h.tick();
    expect(s.youtube.videos).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-3.4 a 5xx after the last piece and a token that is really dead: the person gets the reconnect button, and Retry finds the video', async () => {
    const s = await setup();
    s.youtube.last = 'drop';
    const send = s.youtube.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof send>) => {
      if (s.youtube.videos.length) s.youtube.token = 'google-token-2';
      return send(...args);
    });
    await s.go();
    expect(s.target().state).toBe('needs_attention');
    expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
    s.row.token = 'google-token-2';
    s.clock.advance(60_000);
    await s.h.engine.retry('org_1', 't1', 'owner');
    await s.go();
    await s.h.tick();
    expect(s.youtube.videos).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.13 and when the channel does not show it either, a person decides: never a second upload', async () => {
    const s = await setup();
    s.youtube.last = 'drop';
    s.youtube.hidden = true;
    const send = s.youtube.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof send>) => {
      if (s.youtube.videos.length) s.youtube.forgets = true;
      return send(...args);
    });
    await s.go();
    s.clock.advance(10 * 60_000);
    await s.go();
    expect(s.youtube.sessions).toHaveLength(1);
    expect(s.target().state).toBe('needs_attention');
  });

  it.each([
    [403, 'quotaExceeded', /used all the uploads Google allows/],
    [400, 'uploadLimitExceeded', /this channel cannot upload more videos/i],
  ])('AR-2.9 %s %s before the upload: nothing is posted, and it says whose limit it is', async (status, reason, words) => {
    const s = await setup();
    s.youtube.refuses = { status, reason };
    await s.go();
    expect(s.youtube.videos).toHaveLength(0);
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(words);
  });

  it('AR-2.9 Google in trouble when the upload starts: tried again', async () => {
    const s = await setup();
    s.youtube.refuses = { status: 503, reason: 'backendError' };
    await s.go();
    expect(s.target().state).toBe('scheduled');
    s.youtube.refuses = null;
    s.clock.advance(5 * 60_000);
    await s.go();
    expect(s.youtube.videos).toHaveLength(1);
  });

  it('AR-3.4 a refused token asks for a reconnect', async () => {
    const s = await setup();
    s.youtube.token = 'changed';
    await s.go();
    expect(s.youtube.videos).toHaveLength(0);
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/Reconnect your YouTube account/);
  });

  it('AR-2.10 a video YouTube rejects is told with the reason', async () => {
    const s = await setup();
    s.youtube.uploadStatus = { uploadStatus: 'rejected', rejectionReason: 'duplicate' };
    await s.go();
    await s.h.tick();
    expect(s.target().state).toBe('needs_attention');
    expect(s.alert()).toMatch(/already has the same video/);
  });

  it('YT-9 a post without an audience is never sent: YouTube would make it public', async () => {
    const s = await setup({ title: 'Planting day', selfDeclaredMadeForKids: 'no' });
    await s.go();
    expect(s.youtube.started).toHaveLength(0);
    expect(s.alert()).toMatch(/Nobody chose who can see this video/);
  });

  describe('the posting screen', () => {
    const video = (durationSec: number, width = 1080, height = 1920) => [{ kind: 'video' as const, mime: 'video/mp4', width, height, durationSec, bytes: 1 }];

    it('YT-9 names the channel and asks for title, audience and made for kids, choosing nothing', async () => {
      const { posting } = (await setup()).adapter;
      expect(await posting!.options(channel)).toEqual({ available: true, options: { channel: 'Eco Champions' } });
      const { issues } = await posting!.check(channel, {}, video(30));
      expect(issues.map((i) => i.message)).toEqual([
        expect.stringMatching(/title/i),
        expect.stringMatching(/who can see/i),
        expect.stringMatching(/made for kids/i),
      ]);
      expect(issues.every((i) => i.severity === 'block')).toBe(true);
    });

    it('YT-1 a title that is too long or has < or > is stopped here', async () => {
      const { posting } = (await setup()).adapter;
      const choices = { type: 'public', selfDeclaredMadeForKids: 'no' };
      for (const title of ['a'.repeat(101), 'a < b']) {
        const { issues } = await posting!.check(channel, { ...choices, title }, video(30));
        expect(issues, title).toEqual([expect.objectContaining({ ruleId: 'YT-1', severity: 'block' })]);
      }
      expect(await posting!.check(channel, { ...choices, title: ' Planting day ', made_with_ai: true }, video(30))).toEqual({
        settings: { title: 'Planting day', type: 'public', selfDeclaredMadeForKids: 'no', tags: [], made_with_ai: true },
        issues: [],
      });
    });
  });

  it('D-204 the sign-in asks only for uploading, reading the channel, and who signed in', async () => {
    const { YoutubeProvider } = await load('../../../integrations/social/youtube.provider');
    expect([...new YoutubeProvider().scopes].sort()).toEqual([
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/youtube.upload',
    ]);
  });
});
