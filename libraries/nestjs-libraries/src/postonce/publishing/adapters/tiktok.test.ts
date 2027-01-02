import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdapterRegistry, type PublishRequest } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import type { MediaRow } from '../../composer/media.pick';
import { planSchedule } from '../../composer/schedule.plan';
import { FakeClock, SchedulerHarness } from '../testing/harness';
import { MemoryPublishingStore, newTarget } from '../testing/memory.store';
import { tiktokChecks } from './tiktok.checks';
import { UpstreamPublishAdapter, type Http, type UpstreamGateway } from './upstream.adapter';
import { API, FakeTikTok, VIDEO_URL } from './testing/fake-tiktok';

// the provider waits seconds between two tries of a chunk
vi.mock('@gitroom/helpers/utils/timer', () => ({ timer: async () => undefined }));

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = async (path: string) => import(/* @vite-ignore */ path);

const DUE = new Date('2027-01-15T09:00:00.000Z');
const channel = { organizationId: 'org_1', integrationId: 'int_1' };
const PRIVATE = { privacy_level: 'SELF_ONLY', comment: false, duet: false, stitch: false, video_made_with_ai: false, brand_organic_toggle: false, brand_content_toggle: false, content_posting_method: 'DIRECT_POST' };
const PUBLIC = { ...PRIVATE, privacy_level: 'PUBLIC_TO_EVERYONE', comment: true };
const video = (durationSec = 21) => [{ kind: 'video' as const, mime: 'video/mp4', bytes: 2048, width: 1080, height: 1920, durationSec, fps: 30, videoCodec: 'h264' }];

/** The real TikTok provider and the real gateway, with a stand-in TikTok behind `fetch` and rows in memory. */
async function setup(opts: { settings?: Record<string, unknown>; audited?: boolean; caption?: string } = {}) {
  const tiktok = new FakeTikTok();
  vi.stubGlobal('fetch', tiktok.fetch);
  const { TiktokProvider } = await load('../../../integrations/social/tiktok.provider');
  const { UpstreamGatewayService } = await load('./upstream.gateway');
  const post = { id: 'post_t1', content: opts.caption ?? 'Planting day in Kenya', image: JSON.stringify([{ path: VIDEO_URL }]), settings: JSON.stringify(opts.settings ?? PRIVATE), deletedAt: null };
  const row = { id: 'int_1', internalId: 'open-id', profile: '', token: tiktok.token, refreshToken: 'tt-refresh-1', providerIdentifier: 'tiktok', disabled: false, deletedAt: null };
  const provider = new TiktokProvider();
  const refresh = vi.fn(async (): Promise<{ accessToken: string; refreshToken: string } | false> => {
    tiktok.token = 'tt-token-2';
    row.token = tiktok.token;
    return { accessToken: tiktok.token, refreshToken: 'tt-refresh-2' };
  });
  const gateway: UpstreamGateway = new UpstreamGatewayService(
    { publishSource: async () => ({ createdAt: new Date(DUE.getTime() - 3_600_000), post }) },
    { getIntegrationById: async () => ({ ...row }) },
    { getSocialIntegration: () => provider },
    { updateMedia: async (_id: string, list: unknown[]) => list },
    { refresh },
  );
  const adapter = new UpstreamPublishAdapter(tiktokChecks(tiktok.fetch as unknown as Http, () => !!opts.audited), gateway);
  const store = new MemoryPublishingStore();
  const clock = new FakeClock(DUE);
  const h = new SchedulerHarness(store, new AdapterRegistry([adapter]), clock);
  store.add(newTarget({ id: 't1', postId: 'post_t1', integrationId: 'int_1', platform: 'tiktok', dueAt: DUE, approvalStatus: 'approved', approvedContentHash: approvalHash(approvedContentOf(post)) }));
  const target = () => store.targets.get('t1')!;
  const alert = () => store.alerts.map((a) => JSON.stringify(a)).join(' ');
  return { tiktok, adapter, store, clock, h, refresh, target, alert, row, post };
}

const req: PublishRequest = { targetId: 't1', postId: 'post_t1', idempotencyKey: 'idem_t1', approvedContentHash: null, ...channel };

describe('TikTok publisher, against a stand-in TikTok', () => {
  // the providers and the gateway pull in whole platform clients: slow on a loaded machine
  beforeAll(async () => {
    await load('../../../integrations/social/tiktok.provider');
    await load('./upstream.gateway');
  }, 120000);
  beforeEach(() => vi.spyOn(console, 'log').mockImplementation(() => undefined));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('it goes out', () => {
    it('AR-2.10 a private video is sent once, whole, with the text and choices as approved, and the owner is asked to look', async () => {
      const s = await setup();
      await s.h.tick();
      await s.h.tick();
      expect(s.tiktok.videos).toHaveLength(1);
      expect(s.tiktok.videos[0]).toMatchObject({
        received: s.tiktok.file.length,
        info: { title: 'Planting day in Kenya', privacy_level: 'SELF_ONLY', disable_comment: true, disable_duet: true, disable_stitch: true, brand_content_toggle: false, brand_organic_toggle: false, is_aigc: false },
      });
      // TikTok gives no link to a video only its owner can see: never called live, never a made-up link
      expect(s.target()).toMatchObject({ state: 'needs_attention', permalink: null, externalId: s.tiktok.videos[0].publishId });
      expect(s.alert()).toMatch(/TikTok says the video is posted/);
    });

    it('AR-5.3 what the Schedule screen stores after the approval is what TikTok gets', async () => {
      const s = await setup();
      const choices = { privacy_level: 'SELF_ONLY', comment: true, disclose: true, brand_organic_toggle: true };
      const rendition = { platform: 'tiktok', format: 'video', status: 'completed', probe: { info: video()[0] }, publicUrl: VIDEO_URL } as MediaRow['renditions'][number];
      const plan = planSchedule(
        { localTime: '2027-01-15T09:00', timeZone: 'UTC', mediaIds: ['m1'], variants: [{ integrationId: 'int_1', caption: 'Planting day in Kenya', confirmations: [] }] },
        [{ id: 'int_1', name: 'Owner', platform: 'tiktok', disabled: false, refreshNeeded: false, inBetweenSteps: false }],
        {
          now: new Date(DUE.getTime() - 3_600_000),
          canPublish: () => true,
          mediaFormats: () => s.adapter.mediaFormats,
          media: [{ id: 'm1', type: 'video', alt: null, renditions: [rendition] }],
          posting: new Map([['int_1', await s.adapter.posting!.check(channel, choices, video())]]),
          voice: { bannedChars: [], bannedPhrases: [] },
        },
      );
      expect(plan.problems).toEqual([]);
      const [v] = plan.variants;
      Object.assign(s.post, { content: v.caption, image: v.image, settings: v.settings });
      s.target().approvedContentHash = v.contentHash;
      await s.h.tick();
      expect(s.tiktok.videos).toHaveLength(1);
      expect(s.tiktok.videos[0].info).toMatchObject({ title: 'Planting day in Kenya', privacy_level: 'SELF_ONLY', disable_comment: false, disable_duet: true, brand_organic_toggle: true, brand_content_toggle: false });
      expect(s.tiktok.videos[0].received).toBe(s.tiktok.file.length);
    });

    it('AR-2.10 a public video is live once TikTok gives its ID, and the link keeps every digit', async () => {
      const s = await setup({ settings: PUBLIC, audited: true });
      await s.h.tick();
      await s.h.tick();
      expect(s.tiktok.videos[0].info).toMatchObject({ privacy_level: 'PUBLIC_TO_EVERYONE', disable_comment: false, disable_duet: true });
      expect(s.target()).toMatchObject({ state: 'verified', permalink: 'https://www.tiktok.com/@owner.handle/video/7512345678901234560' });
    });

    it('AR-2.10 a public video that TikTok still reviews is not called live yet', async () => {
      const s = await setup({ settings: PUBLIC, audited: true });
      s.tiktok.moderated = false;
      await s.h.tick();
      expect(s.target().state).toBe('processing');
      s.tiktok.moderate();
      s.clock.advance(60_000);
      await s.h.tick();
      expect(s.target().state).toBe('verified');
      expect(s.tiktok.inits()).toBe(1);
    });

    it('AR-2.10 a public video is live too when TikTok gives no creator info at that moment: the stored handle makes the link', async () => {
      const s = await setup({ settings: PUBLIC, audited: true });
      s.row.profile = 'owner.handle';
      s.tiktok.refuse.push({ path: '/post/publish/creator_info/query/', status: 403, code: 'spam_risk_too_many_posts' });
      await s.h.tick();
      await s.h.tick();
      expect(s.target()).toMatchObject({ state: 'verified', permalink: 'https://www.tiktok.com/@owner.handle/video/7512345678901234560' });
    });

    it('AR-3.4 an expired token is renewed once and the video still goes out once', async () => {
      const s = await setup();
      s.tiktok.token = 'tt-token-after-expiry';
      await s.h.tick();
      await s.h.tick();
      expect(s.refresh).toHaveBeenCalledTimes(1);
      expect(s.tiktok.videos).toHaveLength(1);
      expect(s.target().externalId).toBe(s.tiktok.videos[0].publishId);
    });

    it('AR-3.4 a token that expires while TikTok works on the video is renewed for the status question too', async () => {
      const s = await setup({ settings: PUBLIC, audited: true });
      s.tiktok.moderated = false;
      await s.h.tick();
      s.tiktok.moderate();
      s.tiktok.token = 'tt-token-after-expiry';
      s.clock.advance(60_000);
      await s.h.tick();
      expect(s.refresh).toHaveBeenCalledTimes(1);
      expect(s.target().state).toBe('verified');
    });
  });

  describe('it fails', () => {
    it('AR-2.7 TikTok turns the video down while it works on it: it stops with a plain reason', async () => {
      const s = await setup();
      s.tiktok.verdict = { status: 'FAILED', failReason: 'duration_check_failed' };
      await s.h.tick();
      await s.h.tick();
      expect(s.target().state).toBe('failed');
      expect(s.alert()).toMatch(/length/);
      expect(s.alert()).not.toMatch(/duration_check_failed|Postiz/);
    });

    it('AR-2.13 a retry after TikTok turned the video down asks TikTok first, then sends it again', async () => {
      const s = await setup();
      s.tiktok.verdict = { status: 'FAILED', failReason: 'internal' };
      await s.h.tick();
      await s.h.tick();
      expect(s.target().state).toBe('failed');
      s.tiktok.verdict = { status: 'PUBLISH_COMPLETE' };
      const asked = s.tiktok.calls.length;
      expect(await s.h.engine.retry('org_1', 't1', 'user:u1')).toBe(true);
      await s.h.tick();
      expect(s.tiktok.calls.slice(asked)[0].url).toBe(`${API}/post/publish/status/fetch/`);
      expect(s.tiktok.inits()).toBe(2);
      expect(s.tiktok.videos.filter((v) => v.status === 'PUBLISH_COMPLETE')).toHaveLength(1);
    });

    it('AR-2.7 an account at its posting limit is told so, before anything is uploaded', async () => {
      const s = await setup();
      s.tiktok.refuse.push({ path: '/post/publish/video/init/', status: 403, code: 'spam_risk_too_many_posts' });
      await s.h.tick();
      expect(s.target().state).toBe('failed');
      expect(s.store.attempts[0].reason).toMatch(/cannot make more posts/);
      expect(s.tiktok.videos).toHaveLength(0);
    });

    it('AR-3.4 the limit on how many accounts may post does not send the owner to reconnect', async () => {
      const s = await setup();
      s.tiktok.refuse.push({ path: '/post/publish/video/init/', status: 403, code: 'reached_active_user_cap' });
      await s.h.tick();
      expect(s.target().state).toBe('failed');
      expect(`${s.store.attempts[0].reason} ${s.store.attempts[0].userHint}`).toMatch(/how many accounts/);
      expect(s.alert()).not.toMatch(/reconnect/i);
    });

    it('AR-2.7 a public account is told that TikTok wants it private until the app is audited', async () => {
      const s = await setup();
      s.tiktok.refuse.push({ path: '/post/publish/video/init/', status: 403, code: 'unaudited_client_can_only_post_to_private_accounts' });
      await s.h.tick();
      expect(s.store.attempts[0].reason).toMatch(/has not audited Be Everywhere/);
      expect(s.store.attempts[0].userHint).toMatch(/Set your TikTok account to private/);
    });

    it('AR-2.7 a refusal that comes with HTTP 200 is a refusal, not a post', async () => {
      const s = await setup();
      s.tiktok.refuse.push({ path: '/post/publish/video/init/', status: 200, code: 'spam_risk_user_banned_from_posting' });
      await s.h.tick();
      expect(s.target().state).toBe('failed');
      expect(s.store.attempts[0].reason).toMatch(/does not let this account post/);
    });

    it('AR-2.9 trouble on TikTok’s side before the upload is tried again by itself, and posts once', async () => {
      const s = await setup();
      s.tiktok.refuse.push({ path: '/post/publish/video/init/', status: 500, code: 'internal_error' });
      await s.h.tick();
      expect(s.target().state).toBe('scheduled');
      expect(s.store.attempts[0]).toMatchObject({ outcome: 'transient', retryable: true });
      s.clock.advance(5 * 60_000);
      await s.h.tick();
      expect(s.tiktok.videos).toHaveLength(1);
    });

    it('AR-2.9 an answer that is not from TikTok itself is trouble on the way, not a refusal of the post', async () => {
      const s = await setup();
      s.tiktok.gatewayErrors = 1;
      await s.h.tick();
      expect(s.target().state).toBe('scheduled');
      expect(s.store.attempts[0].reason).toMatch(/TikTok had a problem on its side/);
      expect(s.tiktok.videos).toHaveLength(0);
    });

    it('AR-3.4 a token that cannot be renewed stops the post and asks for a reconnect', async () => {
      const s = await setup();
      s.tiktok.token = 'tt-token-after-expiry';
      s.refresh.mockResolvedValue(false);
      await s.h.tick();
      expect(s.target().state).toBe('failed');
      expect(s.store.attempts[0].userHint).toMatch(/Reconnect your TikTok account/);
      expect(s.tiktok.videos).toHaveLength(0);
    });
  });

  describe('it is not certain', () => {
    it.each(['drop', 'gateway_error'] as const)('AR-2.13 the answer to the last bytes is lost (%s): TikTok’s own verdict decides, nothing is sent again', async (how) => {
      const s = await setup({ settings: PUBLIC, audited: true });
      s.tiktok.afterUpload = how;
      await s.h.tick();
      await s.h.tick();
      expect(s.target().state).toBe('verified');
      expect(s.tiktok.inits()).toBe(1);
    });

    it.each([416, 404, 400])('AR-2.13 a gateway error on the last bytes, then %i for sending them again: still not a refusal, and nothing is posted twice', async (status) => {
      const s = await setup({ settings: PUBLIC, audited: true });
      s.tiktok.afterUpload = 'gateway_error';
      s.tiktok.againStatus = status;
      await s.h.tick();
      await s.h.tick();
      expect(s.target().state).toBe('verified');
      expect(s.tiktok.inits()).toBe(1);
    });

    it('AR-2.13 an upload that broke off is never called posted, and a retry says what to do instead of going round', async () => {
      const s = await setup();
      s.tiktok.breaksOff = true;
      await s.h.tick();
      s.clock.advance(31 * 60_000);
      await s.h.tick();
      expect(s.target().state).toBe('needs_attention');
      await s.h.engine.retry('org_1', 't1', 'user:u1');
      await s.h.tick();
      expect(s.target().state).toBe('needs_attention');
      expect(s.store.transitions.map((t) => t.toState)).not.toContain('published');
      expect(s.store.attempts.at(-1)?.userHint).toMatch(/skip this post and write it again in Schedule/);
      expect(s.tiktok.inits()).toBe(1);
    });

    it('AR-2.13 an upload that takes most of an hour raises no alarm while it runs', async () => {
      const s = await setup();
      s.tiktok.afterUpload = 'hang';
      await s.h.tick();
      s.clock.advance(59 * 60_000);
      await s.h.tick();
      expect(s.target().state).toBe('publishing');
      expect(s.store.alerts).toHaveLength(0);
    });

    it('AR-3.4 a 5xx after the last bytes and a token that is really dead: the person gets the reconnect button, and Retry finds the video', async () => {
      const s = await setup({ settings: PUBLIC, audited: true });
      s.refresh.mockResolvedValue(false as never);
      s.tiktok.afterUpload = 'gateway_error';
      const send = s.tiktok.fetch;
      vi.stubGlobal('fetch', async (...args: Parameters<typeof send>) => {
        const answer = await send(...args);
        if (args[1]?.method === 'PUT') s.tiktok.token = 'tt-token-2';
        return answer;
      });
      await s.h.tick();
      s.clock.advance(31 * 60_000);
      await s.h.tick();
      expect(s.target().state).toBe('needs_attention');
      expect(s.store.alerts.at(-1)!.payload.actions.map((a) => a.kind)).toContain('reconnect');
      s.row.token = 'tt-token-2';
      await s.h.engine.retry('org_1', 't1', 'user:u1');
      await s.h.tick();
      await s.h.tick();
      expect(s.tiktok.inits()).toBe(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-2.13 the worker dies after the upload: the owner is asked, and a retry does not send it again', async () => {
      const s = await setup();
      s.tiktok.afterUpload = 'hang';
      await s.h.tick();
      s.h.restartWorker();
      s.clock.advance(71 * 60_000);
      await s.h.tick();
      expect(s.target().state).toBe('needs_attention');
      s.tiktok.afterUpload = 'answer';
      await s.h.engine.retry('org_1', 't1', 'user:u1');
      await s.h.tick();
      expect(s.target().state).toBe('needs_attention');
      expect(s.tiktok.inits()).toBe(1);
    });

    it('AR-2.13 the receipt of an earlier, failed upload never stands in for one that got lost', async () => {
      const s = await setup();
      s.tiktok.verdict = { status: 'FAILED', failReason: 'internal' };
      await s.h.tick();
      await s.h.tick();
      expect(s.target()).toMatchObject({ state: 'failed', externalId: s.tiktok.videos[0].publishId });
      // the second one arrives whole and posts, and the worker dies before it can note the receipt
      s.tiktok.verdict = { status: 'PUBLISH_COMPLETE' };
      s.tiktok.afterUpload = 'hang';
      await s.h.engine.retry('org_1', 't1', 'user:u1');
      await s.h.tick();
      s.h.restartWorker();
      s.tiktok.afterUpload = 'answer';
      s.clock.advance(71 * 60_000);
      await s.h.tick();
      expect(s.target().state).toBe('needs_attention');
      await s.h.engine.retry('org_1', 't1', 'user:u1');
      await s.h.tick();
      expect(s.tiktok.inits()).toBe(2);
      expect(s.tiktok.videos.filter((v) => v.status === 'PUBLISH_COMPLETE')).toHaveLength(1);
    });

    it('AR-2.10 a video TikTok never finishes goes to the owner, not to "live"', async () => {
      const s = await setup();
      s.tiktok.verdict = { status: 'PROCESSING_UPLOAD' };
      await s.h.tick();
      expect(s.target().state).toBe('processing');
      s.clock.advance(31 * 60_000);
      await s.h.tick();
      expect(s.target().state).toBe('needs_attention');
    });

    it('AR-2.13 a status question TikTok does not answer is never proof that the video is not there', async () => {
      const s = await setup();
      const http = vi.fn(async () => ({ status: 503, headers: { get: () => null }, text: async () => 'Service Unavailable' }));
      const checks = tiktokChecks(http);
      const ctx = { account: { internalId: 'open-id', profile: null, token: 't' }, text: '', since: DUE, settings: PRIVATE };
      expect(await checks.lookup({ ...ctx, externalId: 'v_pub_file~v2-1.7001' })).toMatchObject({ kind: 'not_found', certain: false });
      expect(await checks.lookup(ctx)).toMatchObject({ kind: 'not_found', certain: false });
      expect(await checks.verify(ctx, 'v_pub_file~v2-1.7001')).toMatchObject({ kind: 'pending' });
      expect(s.tiktok.calls).toHaveLength(0);
    });
  });

  it('AR-8.5 no token reaches an attempt, a transition, an alert or the posting screen', async () => {
    const s = await setup();
    s.tiktok.token = 'tt-token-after-expiry';
    await s.h.tick();
    await s.h.tick();
    const seen = JSON.stringify([s.store.attempts, s.store.transitions, s.store.alerts, await s.adapter.posting!.options(channel)]);
    expect(seen).not.toMatch(/tt-token|tt-refresh/);
  });

  it('TT-7 a video without a chosen audience is never sent as public', async () => {
    const { privacy_level: _none, ...without } = PRIVATE;
    const s = await setup({ settings: without });
    await s.h.tick();
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/Nobody chose who can view this video/);
    expect(s.tiktok.videos).toHaveLength(0);
  });

  it('D-182 it says that it takes a video, and nothing else', async () => {
    const s = await setup();
    expect(s.adapter.mediaFormats).toEqual(['video']);
    expect(await s.adapter.lookup(req)).toMatchObject({ kind: 'not_found', certain: false });
  });
});

describe('TT-7 the posting screen, as TikTok’s content sharing guidelines ask (read 2026-12-25)', () => {
  beforeAll(async () => {
    await load('../../../integrations/social/tiktok.provider');
    await load('./upstream.gateway');
  }, 120000);
  afterEach(() => vi.unstubAllGlobals());

  const check = async (choices: Record<string, unknown>, opts: { audited?: boolean; creator?: Partial<FakeTikTok['creator']>; seconds?: number } = {}) => {
    const s = await setup({ audited: opts.audited });
    Object.assign(s.tiktok.creator, opts.creator);
    return s.adapter.posting!.check(channel, choices, video(opts.seconds));
  };
  const blocked = (r: { issues: { severity: string; message: string }[] }) => r.issues.filter((i) => i.severity === 'block').map((i) => i.message).join(' ');

  it('TT-7 the screen gets the account’s name and what TikTok lets it choose, read live', async () => {
    const s = await setup();
    expect(await s.adapter.posting!.options(channel)).toEqual({
      available: true,
      options: {
        nickname: 'Owner Nick',
        username: 'owner.handle',
        privacyOptions: ['FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
        allowedPrivacy: ['SELF_ONLY'],
        audited: false,
        publicAccount: false,
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxDurationSec: 300,
      },
    });
  });

  it('TT-7 when TikTok says the account cannot post now, the attempt stops and says to try again later', async () => {
    const s = await setup();
    s.tiktok.refuse.push({ path: '/post/publish/creator_info/query/', status: 200, code: 'spam_risk_too_many_posts' });
    const options = await s.adapter.posting!.options(channel);
    expect(options).toMatchObject({ available: false, reason: expect.stringMatching(/cannot make more posts.*Try again later/) });
    s.tiktok.refuse.push({ path: '/post/publish/creator_info/query/', status: 200, code: 'spam_risk_too_many_posts' });
    expect(blocked(await s.adapter.posting!.check(channel, PRIVATE, video()))).toMatch(/cannot make more posts/);
  });

  it('TT-7 when TikTok cannot be reached, nothing is guessed', async () => {
    const s = await setup();
    s.tiktok.refuse.push({ path: '/post/publish/creator_info/query/', status: 503, code: 'internal_error' });
    expect(await s.adapter.posting!.options(channel)).toMatchObject({ available: false, reason: expect.stringMatching(/Try again in a minute/) });
    s.row.token = 'old';
    s.refresh.mockResolvedValue(false);
    expect(await s.adapter.posting!.options(channel)).toMatchObject({ available: false, reason: expect.stringMatching(/Reconnect your TikTok account/) });
  });

  it('TT-7 no audience is chosen for the person', async () => {
    const r = await check({});
    expect(blocked(r)).toMatch(/Choose who can view this video/);
    expect(r.settings.privacy_level).toBeUndefined();
  });

  it('TT-7 comment, duet and stitch are off unless turned on, and stored in one fixed form', async () => {
    const r = await check({ privacy_level: 'SELF_ONLY', extra: 'dropped', content_posting_method: 'UPLOAD' });
    expect(r.issues).toEqual([]);
    expect(r.settings).toEqual(PRIVATE);
  });

  it('TT-7 an audience the account does not have is refused, and so is one this app may not use yet', async () => {
    expect(blocked(await check({ ...PRIVATE, privacy_level: 'PUBLIC_TO_EVERYONE' }, { audited: true }))).toMatch(/does not offer/);
    expect(blocked(await check({ ...PRIVATE, privacy_level: 'MUTUAL_FOLLOW_FRIENDS' }))).toMatch(/has not audited Be Everywhere.*only you/i);
    expect(blocked(await check({ ...PRIVATE, privacy_level: 'MUTUAL_FOLLOW_FRIENDS' }, { audited: true }))).toBe('');
  });

  it('TT-7 a public account is warned to go private before the time, while the app is not audited', async () => {
    const creator = { privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'] };
    const r = await check(PRIVATE, { creator });
    expect(r.issues).toEqual([{ ruleId: 'TT-7', severity: 'warn', message: expect.stringMatching(/Set your TikTok account to private/) }]);
    expect((await check(PRIVATE, { creator, audited: true })).issues).toEqual([]);
  });

  it('TT-7 what the account turned off cannot be turned on here', async () => {
    const r = await check({ ...PRIVATE, comment: true, duet: true, stitch: true }, { creator: { comment_disabled: true, stitch_disabled: true } });
    expect(blocked(r)).toMatch(/comments/i);
    expect(blocked(r)).toMatch(/stitch/i);
    expect(blocked(r)).not.toMatch(/duet/i);
  });

  it('TT-7 commercial content: say which, and branded content is never private', async () => {
    expect(blocked(await check({ ...PRIVATE, disclose: true }))).toBe('You need to indicate if your content promotes yourself, a third party, or both.');
    const own = await check({ ...PRIVATE, disclose: true, brand_organic_toggle: true });
    expect(own.issues).toEqual([]);
    expect(own.settings).toMatchObject({ brand_organic_toggle: true, brand_content_toggle: false });
    expect(blocked(await check({ ...PRIVATE, disclose: true, brand_content_toggle: true }))).toMatch(/Branded content visibility cannot be set to private/);
    // the switch is off: what was ticked under it does not count
    expect((await check({ ...PRIVATE, brand_content_toggle: true })).settings).toMatchObject({ brand_content_toggle: false });
  });

  it('TT-7 a video longer than this account may post is refused, with both lengths', async () => {
    expect(blocked(await check(PRIVATE, { seconds: 301 }))).toMatch(/301 seconds.*300 seconds/);
    expect(blocked(await check(PRIVATE, { seconds: 300 }))).toBe('');
  });

  it('TT-7 no text a person can read has a long dash', async () => {
    const all = JSON.stringify([await check({ comment: true, disclose: true }, { creator: { comment_disabled: true }, seconds: 999 }), await check({ ...PRIVATE, privacy_level: 'X' })]);
    expect(all).not.toMatch(/[\u2013\u2014]/);
  });
});
