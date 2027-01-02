import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdapterRegistry, type PublishRequest } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import type { MediaRow } from '../../composer/media.pick';
import { planSchedule } from '../../composer/schedule.plan';
import { getProfile } from '../../profiles';
import { FakeClock, SchedulerHarness } from '../testing/harness';
import { MemoryPublishingStore, newTarget } from '../testing/memory.store';
import { instagramChecks } from './instagram.checks';
import { GRAPH as USED_GRAPH } from './meta';
import { UpstreamPublishAdapter, type Http, type UpstreamGateway } from './upstream.adapter';
import { FakeInstagram, GRAPH, IG_ID } from './testing/fake-instagram';

// the waits between two questions about a container
vi.mock('@gitroom/helpers/utils/timer', () => ({ timer: async () => undefined }));

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = async (path: string) => import(/* @vite-ignore */ path);

const DUE = new Date('2027-01-15T09:00:00.000Z');
const channel = { organizationId: 'org_1', integrationId: 'int_1' };
const PICTURE = 'https://files.example/uploads/2027/01/15/one.jpg';
const SECOND = 'https://files.example/uploads/2027/01/15/two.jpg';
const VIDEO = 'https://files.example/uploads/2027/01/15/reel.mp4';
const CAPTION = 'Planting day in Kenya with @grove.friends';
const settingsFor = (...names: string[]) => ({ post_type: 'post', ...(names.length ? { collaborators: names.map((label) => ({ label })) } : {}) });
const MAX = getProfile('instagram')!.collaborators!.max.value;

/** The real Instagram provider and the real gateway, with a stand-in Instagram behind `fetch` and rows in memory. */
async function setup(opts: { files?: string[]; names?: string[]; caption?: string } = {}) {
  const instagram = new FakeInstagram();
  vi.stubGlobal('fetch', instagram.fetch);
  const { InstagramProvider } = await load('../../../integrations/social/instagram.provider');
  const { UpstreamGatewayService } = await load('./upstream.gateway');
  const post = {
    id: 'post_t1',
    content: opts.caption ?? CAPTION,
    image: JSON.stringify((opts.files ?? [PICTURE]).map((path) => ({ path }))),
    settings: JSON.stringify(settingsFor(...(opts.names ?? []))),
    deletedAt: null,
  };
  const row = { id: 'int_1', internalId: IG_ID, profile: 'owner.handle', token: 'page-token-1___user-token-1', refreshToken: '', providerIdentifier: 'instagram', disabled: false, deletedAt: null };
  const provider = new InstagramProvider();
  const refresh = vi.fn(async () => false);
  const gateway: UpstreamGateway = new UpstreamGatewayService(
    { publishSource: async () => ({ createdAt: new Date(DUE.getTime() - 3_600_000), post }) },
    { getIntegrationById: async () => ({ ...row }) },
    { getSocialIntegration: () => provider },
    { updateMedia: async (_id: string, list: unknown[]) => list },
    { refresh },
  );
  const adapter = new UpstreamPublishAdapter(instagramChecks(instagram.fetch as unknown as Http), gateway);
  const store = new MemoryPublishingStore();
  const clock = new FakeClock(DUE);
  instagram.clock = clock.get;
  const h = new SchedulerHarness(store, new AdapterRegistry([adapter]), clock);
  store.add(newTarget({ id: 't1', postId: 'post_t1', integrationId: 'int_1', platform: 'instagram', dueAt: DUE, approvalStatus: 'approved', approvedContentHash: approvalHash(approvedContentOf(post)) }));
  const target = () => store.targets.get('t1')!;
  const alert = () => store.alerts.map((a) => JSON.stringify(a)).join(' ');
  /** runs the scheduler until the publish call has settled */
  const go = async () => {
    await h.tick();
    await vi.waitFor(() => expect(h.running.size).toBe(0));
  };
  return { instagram, adapter, store, clock, h, target, alert, go, post, row, refresh };
}

const req: PublishRequest = { targetId: 't1', postId: 'post_t1', idempotencyKey: 'idem_t1', approvedContentHash: null, ...channel };

describe('Instagram publisher, against a stand-in Instagram', () => {
  beforeAll(async () => {
    await load('../../../integrations/social/instagram.provider');
    await load('./upstream.gateway');
  }, 120000);
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('IG-9 the reads use the same version of the API as the provider', async () => {
    const { META_GRAPH_API_VERSION } = await load('../../../integrations/social/facebook.provider');
    expect(USED_GRAPH).toBe(`https://graph.facebook.com/${META_GRAPH_API_VERSION}`);
    expect(GRAPH).toBe(USED_GRAPH);
  });

  describe('it goes out', () => {
    it.each([
      ['a picture', [PICTURE], { image_url: PICTURE }],
      ['a Reel', [VIDEO], { video_url: VIDEO, media_type: 'REELS' }],
      ['a carousel', [PICTURE, SECOND], { media_type: 'CAROUSEL' }],
    ])('AR-2.10 IG-9 %s is posted once with its collaborators, and its link is fetched', async (_name, files, params) => {
      const s = await setup({ files, names: ['grove.friends', 'tree_club'] });
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.instagram.media[0].collaborators).toEqual(['grove.friends', 'tree_club']);
      expect(s.instagram.parents()).toHaveLength(1);
      expect(s.instagram.parents()[0].params).toMatchObject({ ...params, caption: CAPTION });
      expect(s.target()).toMatchObject({ state: 'verified', permalink: 'https://www.instagram.com/p/POST1/' });
      // on the carousel itself, never on a picture in it
      expect(s.instagram.containers.filter((c) => c.params.is_carousel_item && c.params.collaborators)).toEqual([]);
    });

    it('IG-9 without collaborators nothing is asked for', async () => {
      const s = await setup();
      await s.go();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.instagram.containers[0].params).not.toHaveProperty('collaborators');
    });

    it('AR-2.10 it waits while Instagram works on a video, then posts it once', async () => {
      const s = await setup({ files: [VIDEO] });
      s.instagram.slowness = 6;
      await s.go();
      expect(s.instagram.publishCalls()).toBe(1);
      expect(s.instagram.media).toHaveLength(1);
    });
  });

  describe('it fails', () => {
    it.each([
      ['a picture', [PICTURE]],
      ['a carousel', [PICTURE, SECOND]],
    ])('IG-9 %s with a name Instagram does not accept is not posted at all, and the person is told why', async (_name, files) => {
      const s = await setup({ files, names: ['grove.friends', 'mispeled'] });
      s.instagram.refusedNames = ['mispeled'];
      await s.go();
      s.clock.advance(20 * 60_000);
      await s.go();
      expect(s.target().state).toBe('failed');
      expect(s.instagram.publishCalls()).toBe(0);
      expect(s.instagram.media).toHaveLength(0);
      expect(s.alert()).toMatch(/did not accept one of the collaborators, so nothing was posted/);
      expect(s.alert()).toMatch(/spelling/);
      expect(s.alert()).toMatch(/public/);
    });

    it('AR-2.13 the answer to the publish call is lost: the post is found and not sent again', async () => {
      const s = await setup({ names: ['grove.friends'] });
      s.instagram.publish = 'drop';
      await s.go();
      s.clock.advance(5 * 60_000);
      await s.go();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.instagram.publishCalls()).toBe(1);
      expect(s.target()).toMatchObject({ state: 'verified', permalink: 'https://www.instagram.com/p/POST1/' });
    });

    it.each(['create_failed', 'blocked'] as const)('AR-2.13 Instagram answers %s and publishes anyway: found, never sent twice', async (how) => {
      const s = await setup();
      s.instagram.publish = how;
      await s.go();
      s.clock.advance(5 * 60_000);
      await s.go();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.instagram.publishCalls()).toBe(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-2.13 the connection breaks before Instagram published: it is surely not there, so it is tried again and goes out once', async () => {
      const s = await setup();
      s.instagram.publish = 'break';
      await s.go();
      expect(s.target().state).toBe('scheduled');
      s.instagram.publish = 'answer';
      s.clock.advance(6 * 60_000);
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-2.13 the worker dies after Instagram published: the post is found, no second one', async () => {
      const s = await setup();
      s.instagram.publish = 'hang';
      await s.h.tick();
      await vi.waitFor(() => expect(s.instagram.media).toHaveLength(1));
      s.h.restartWorker();
      s.clock.advance(11 * 60_000);
      await s.h.tick();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-2.9 trouble at Instagram before the publish call is no risk of a second post: it is tried again', async () => {
      const s = await setup();
      s.instagram.creationErrors = 1;
      await s.go();
      expect(s.target().state).toBe('scheduled');
      expect(s.store.attempts[0].outcome).toBe('transient');
      s.clock.advance(5 * 60_000);
      await s.go();
      expect(s.instagram.media).toHaveLength(1);
    });

    it('AR-2.13 a video that never finishes is given up before the publish call, never after it', async () => {
      const s = await setup({ files: [VIDEO] });
      s.instagram.slowness = Infinity;
      await s.go();
      expect(s.instagram.publishCalls()).toBe(0);
      expect(s.target().state).toBe('scheduled');
      expect(s.store.attempts[0].reason).toMatch(/still working on the media/);
    });

    it('AR-2.13 Instagram says "blocked", publishes anyway and does not show it at first: PostOnce stops and a retry by hand finds the post', async () => {
      const s = await setup();
      s.instagram.publish = 'blocked';
      s.instagram.hidden = true;
      await s.go();
      expect(s.store.attempts[0].outcome).toBe('unknown');
      expect(s.target().state).toBe('needs_attention');
      s.instagram.publish = 'answer';
      s.clock.advance(20_000);
      await s.go();
      expect(s.instagram.publishCalls()).toBe(1);
      s.instagram.hidden = false;
      expect(await s.h.engine.retry('org_1', 't1', 'user:u1')).toBe(true);
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.instagram.publishCalls()).toBe(1);
      expect(s.target().state).toBe('verified');
    });

    it.each([
      ['a 5xx and a token that is really dead', ['Error validating access token: Session has expired', 190, 463], 1],
      ['a 500 that says nothing, and the repeated call is refused for its token', ['An unknown error occurred', 1], 2],
    ] as [string, [string, number, number?], number][])('AR-3.4 AR-2.13 %s: the person gets the reconnect button, and Retry finds the post', async (_name, after, calls) => {
      const s = await setup();
      s.instagram.publish = 'error_after';
      s.instagram.after = after;
      s.instagram.diesAfter = true;
      await s.go();
      expect(s.instagram.publishCalls()).toBe(calls);
      expect(s.target().state).toBe('needs_attention');
      expect(s.store.attempts[0].outcome).toBe('unknown');
      expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
      s.instagram.publish = 'answer';
      s.row.token = 'page-token-2___user-token-2';
      s.clock.advance(60_000);
      await s.h.engine.retry('org_1', 't1', 'owner');
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.target().state).toBe('verified');
    }, 20_000);

    it.each([
      ['a refusal of a collaborator', ['Invalid user id', 100, 2207018]],
      ['the daily limit', ['You reached maximum number of posts', -1, 2207042]],
      ['a block', ['Action is blocked', 4, 2207051]],
    ] as [string, [string, number, number?]][])('AR-2.13 a 500 that names %s, with the post made and not shown yet: never "nothing was posted", and one post', async (_name, after) => {
      const s = await setup();
      s.instagram.publish = 'error_after';
      s.instagram.after = after;
      s.instagram.hidden = true;
      await s.go();
      expect(s.store.attempts[0].outcome).toBe('unknown');
      expect(s.store.attempts[0].reason ?? '').not.toMatch(/nothing was posted/);
      s.instagram.publish = 'answer';
      s.instagram.hidden = false;
      if (s.target().state === 'needs_attention') await s.h.engine.retry('org_1', 't1', 'owner');
      s.clock.advance(10 * 60_000);
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-2.13 Instagram really blocks the post: it is not sent again without a person', async () => {
      const s = await setup();
      s.instagram.publish = 'refused';
      await s.go();
      for (let i = 0; i < 6; i++) {
        s.clock.advance(4 * 60_000);
        await s.go();
      }
      expect(s.instagram.publishCalls()).toBe(1);
      expect(s.target().state).toBe('needs_attention');
      expect(s.alert()).toMatch(/blocked your request/);
      expect(s.alert()).toMatch(/Check your Instagram profile/);
    });

    it('AR-2.13 an unclear answer to the publish call is given time to show before the next try', async () => {
      const s = await setup();
      s.instagram.publish = 'create_failed';
      s.instagram.hidden = true;
      await s.go();
      expect(s.target().state).toBe('scheduled');
      s.instagram.publish = 'answer';
      s.clock.advance(4 * 60_000);
      await s.go();
      expect(s.instagram.publishCalls()).toBe(1);
      s.instagram.hidden = false;
      s.clock.advance(2 * 60_000);
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-2.13 the daily limit named by a second call of the provider does not hide the post of the first', async () => {
      const s = await setup();
      s.instagram.publish = 'limit_after';
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-3.4 a connection that ran out before the post was due asks for a reconnect and marks the channel', async () => {
      const s = await setup();
      s.instagram.userToken = s.instagram.pageToken = 'changed';
      await s.go();
      expect(s.target().state).toBe('failed');
      expect(s.refresh).toHaveBeenCalled();
      expect(s.alert()).toMatch(/Reconnect your Instagram account/);
      expect(s.alert()).not.toMatch(/permission/i);
    });

    it.each([
      ['turned off', { disabled: true }, /turned off\. Turn it on/],
      ['removed', { deletedAt: new Date() }, /was removed\. Connect it again/],
    ])('AR-2.7 a channel that was %s is named as the reason, and nothing is tried again', async (_name, change, words) => {
      const s = await setup();
      Object.assign(s.row, change);
      await s.go();
      expect(s.target().state).toBe('failed');
      expect(s.alert()).toMatch(words);
      expect(s.instagram.containers).toHaveLength(0);
    });

    it('AR-2.9 too many calls while the post is prepared is waited out, and the post goes out once', async () => {
      const s = await setup();
      s.instagram.creationLimits = 1;
      await s.go();
      expect(s.target().state).toBe('scheduled');
      expect(s.store.attempts[0].outcome).toBe('transient');
      s.clock.advance(5 * 60_000);
      await s.go();
      expect(s.instagram.media).toHaveLength(1);
    });

    it('AR-2.13 trouble while the carousel itself is made is before the publish call, so nobody has to look whether it is live', async () => {
      const s = await setup({ files: [PICTURE, SECOND], caption: '' });
      s.instagram.media.push({ id: '1', caption: '', timestamp: '2027-01-15T08:59:00+0000', permalink: 'https://www.instagram.com/p/OTHER/', collaborators: [] });
      s.instagram.carouselErrors = 1;
      await s.go();
      expect(s.instagram.publishCalls()).toBe(0);
      expect(s.target().state).toBe('scheduled');
      expect(s.store.attempts[0].outcome).toBe('transient');
    });

    it('AR-2.13 a restart while Instagram still works on a video leaves no doubt: nothing was sent, so it is sent later, once', async () => {
      const s = await setup({ files: [VIDEO] });
      s.instagram.statusHangs = true;
      await s.h.tick();
      await vi.waitFor(() => expect(s.instagram.containers).toHaveLength(1));
      s.h.restartWorker();
      s.instagram.statusHangs = false;
      s.clock.advance(11 * 60_000);
      await s.h.tick();
      await s.go();
      await s.h.tick();
      expect(s.instagram.media).toHaveLength(1);
      expect(s.target().state).toBe('verified');
    });

    it('AR-2.13 a worker whose claim is gone by the time the media is ready publishes nothing', async () => {
      const s = await setup();
      expect(await s.adapter.publish(req, async () => false)).toMatchObject({ kind: 'failed', failure: { mayHavePosted: false } });
      expect(s.instagram.containers).toHaveLength(1);
      expect(s.instagram.publishCalls()).toBe(0);
    });

    it('AR-3.4 a connection Instagram no longer accepts asks for a reconnect', async () => {
      const s = await setup();
      s.instagram.userToken = 'changed';
      const answer = await s.adapter.posting!.options(channel);
      expect(answer).toMatchObject({ available: false });
      expect('reason' in answer && answer.reason).toMatch(/Reconnect your Instagram account/);
    });
  });

  describe('looking for a post', () => {
    it('AR-2.13 two posts without words cannot be told apart, so nobody guesses', async () => {
      const s = await setup({ caption: '' });
      s.instagram.media.push({ id: '1', caption: '', timestamp: '2027-01-15T08:59:00+0000', permalink: 'https://www.instagram.com/p/OTHER/', collaborators: [] });
      expect(await s.adapter.lookup(req)).toMatchObject({ kind: 'not_found', certain: false });
    });

    it('AR-2.13 Instagram may leave the @ out of a caption it gives back; the post is still found', async () => {
      const s = await setup();
      s.instagram.media.push({ id: '1', caption: CAPTION.replace('@', ''), timestamp: '2027-01-15T09:00:00+0000', permalink: 'https://www.instagram.com/p/MINE/', collaborators: [] });
      expect(await s.adapter.lookup(req)).toMatchObject({ kind: 'found', permalink: 'https://www.instagram.com/p/MINE/' });
    });

    it('AR-2.13 the same words from before this post was scheduled are another post', async () => {
      const s = await setup();
      s.instagram.media.push({ id: '1', caption: CAPTION, timestamp: '2027-01-14T09:00:00+0000', permalink: 'https://www.instagram.com/p/OLD/', collaborators: [] });
      expect(await s.adapter.lookup(req)).toMatchObject({ kind: 'not_found', certain: true });
    });
  });

  describe('the invitations', () => {
    it('IG-9 after the post is live it says who accepted, who has not answered and who is not listed', async () => {
      const s = await setup({ names: ['grove.friends', 'tree_club', 'gone.away'] });
      s.instagram.answers['grove.friends'] = 'Accepted';
      s.instagram.answers['gone.away'] = 'declined';
      await s.go();
      const externalId = s.target().externalId!;
      expect(await s.adapter.collaborators!.statuses({ ...req, externalId })).toEqual([
        { name: 'grove.friends', status: 'accepted' },
        { name: 'tree_club', status: 'waiting' },
        { name: 'gone.away', status: 'not_listed' },
      ]);
    });

    it('IG-9 it works too when only the container is known, because the answer to the publish call was lost', async () => {
      const s = await setup({ names: ['grove.friends'] });
      s.instagram.publish = 'drop';
      await s.go();
      expect(await s.adapter.collaborators!.statuses({ ...req, externalId: s.target().externalId! })).toEqual([{ name: 'grove.friends', status: 'waiting' }]);
    });
  });

  describe('the choices in Schedule', () => {
    const picture = { kind: 'image' as const, mime: 'image/jpeg', bytes: 2048, width: 1080, height: 1350 };
    const check = async (typed?: string) => {
      const s = await setup();
      return s.adapter.posting!.check(channel, typed === undefined ? {} : { collaborators: typed }, [picture]);
    };

    it('IG-9 names are taken with or without @, once each, in any of the usual ways to write a list', async () => {
      expect(await check('@Grove.Friends, tree_club\n＠tree_club')).toMatchObject({ issues: [], settings: { post_type: 'post', collaborators: [{ label: 'grove.friends' }, { label: 'tree_club' }] } });
    });

    it('IG-9 names that are not text are refused, not dropped', async () => {
      const s = await setup();
      expect((await s.adapter.posting!.check(channel, { collaborators: ['grove.friends'] }, [picture])).issues).toEqual([expect.objectContaining({ severity: 'block' })]);
    });

    it('IG-9 none is fine', async () => {
      expect(await check()).toMatchObject({ issues: [], settings: { post_type: 'post' } });
    });

    it('IG-9 more than Instagram allows, a name it cannot have, and the own account are refused before anything is sent', async () => {
      const many = Array.from({ length: MAX + 1 }, (_, i) => `friend${i}`).join(' ');
      expect((await check(many)).issues).toEqual([expect.objectContaining({ severity: 'block', message: expect.stringContaining(`at most ${MAX}`) })]);
      expect((await check('instagram.com/friend')).issues[0].message).toMatch(/"instagram.com\/friend" is not an Instagram username/);
      expect((await check('@owner.handle')).issues[0].message).toMatch(/your own account/);
    });

    it('IG-9 the screen gets the number from the profile, the own name and what is left of the daily limit', async () => {
      const s = await setup();
      expect(await s.adapter.posting!.options(channel)).toEqual({ available: true, options: { username: 'owner.handle', maxCollaborators: MAX, used: 3, limit: 50 } });
    });

    it('AR-5.3 IG-9 the names are part of what is approved, and what is stored is what Instagram gets', async () => {
      const s = await setup();
      const rendition = { platform: 'instagram', format: 'image', status: 'completed', probe: { info: picture }, publicUrl: PICTURE } as MediaRow['renditions'][number];
      const plan = async (typed: string) =>
        planSchedule(
          { localTime: '2027-01-15T09:00', timeZone: 'UTC', mediaIds: ['m1'], variants: [{ integrationId: 'int_1', caption: 'Planting day in Kenya', confirmations: [] }] },
          [{ id: 'int_1', name: 'Owner', platform: 'instagram', disabled: false, refreshNeeded: false, inBetweenSteps: false }],
          {
            now: new Date(DUE.getTime() - 3_600_000),
            canPublish: () => true,
            mediaFormats: () => s.adapter.mediaFormats,
            accountTypes: () => s.adapter.accountTypes,
            media: [{ id: 'm1', type: 'image', alt: 'People planting trees', renditions: [rendition] }],
            posting: new Map([['int_1', await s.adapter.posting!.check(channel, { collaborators: typed }, [picture])]]),
            voice: { bannedChars: [], bannedPhrases: [] },
          },
        );
      const [v] = (await plan('@grove.friends')).variants;
      expect(v).toMatchObject({ ok: true, format: 'image' });
      expect((await plan('@someone.else')).variants[0].contentHash).not.toBe(v.contentHash);
      Object.assign(s.post, { content: v.caption, image: v.image, settings: v.settings });
      s.target().approvedContentHash = v.contentHash;
      await s.go();
      expect(s.instagram.media[0].collaborators).toEqual(['grove.friends']);
    });

    it('AR-2.14 IG-9 a post that failed and is moved to another time still invites the same people', async () => {
      const s = await setup({ names: ['grove.friends'] });
      s.instagram.refusedNames = ['grove.friends'];
      await s.go();
      expect(s.target().state).toBe('failed');
      s.instagram.refusedNames = [];
      const dueAt = new Date(DUE.getTime() + 86_400_000);
      expect(await s.h.engine.reschedule('org_1', 't1', { dueAt, timeZone: 'UTC', localTime: '2027-01-16T09:00', adjusted: null }, 'user:1')).toBe(true);
      s.clock.now = dueAt;
      await s.go();
      expect(s.instagram.media[0].collaborators).toEqual(['grove.friends']);
    });
  });
});

describe('D-214 a comment from the Calendar is made once', () => {
  const comment = async (platform: 'instagram' | 'threads', fails: 'publish' | 'link') => {
    const made: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname;
      const making = init.method === 'POST' && /\/(comments|threads_publish)$/.test(path);
      if (making) made.push(path);
      if (making && fails === 'publish') return Response.json({ error: { message: 'An unknown error occurred', code: 1 } }, { status: 500 });
      if (String(input).includes('permalink')) return Response.json({ error: { message: 'Error validating access token', code: 190 } }, { status: 400 });
      return Response.json({ id: 'c1', status: 'FINISHED' });
    });
    const file = `../../../integrations/social/${platform}.provider`;
    const loaded = await import(/* @vite-ignore */ file);
    const provider = new (platform === 'instagram' ? loaded.InstagramProvider : loaded.ThreadsProvider)();
    const end = await provider.comment('1', 'post1', undefined, 'page___user', [{ id: 'p2', message: 'First!', settings: {}, media: [] }], { profile: 'owner.handle' }).catch((e: Error) => e);
    return { made, end };
  };

  it('D-214 Instagram: a 500 after the comment was made brings no second comment', async () => {
    const { made, end } = await comment('instagram', 'publish');
    expect(made).toHaveLength(1);
    expect(end.message).toMatch(/may be live/);
  });

  it.each(['instagram', 'threads'] as const)('D-214 %s: a comment that was made is done, also when its link cannot be read', async (platform) => {
    const { made, end } = await comment(platform, 'link');
    expect(made).toHaveLength(1);
    expect(end).toEqual([expect.objectContaining({ id: 'p2', postId: 'c1', status: 'success', releaseURL: expect.stringContaining('owner.handle') })]);
  });
});
