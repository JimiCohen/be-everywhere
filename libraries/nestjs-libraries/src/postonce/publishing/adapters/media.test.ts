import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import { FakeClock, SchedulerHarness } from '../testing/harness';
import { MemoryPublishingStore, newTarget } from '../testing/memory.store';
import { blueskyChecks } from './bluesky.checks';
import { linkedinChecks } from './linkedin.checks';
import { mastodonChecks } from './mastodon.checks';
import { FakeBluesky } from './testing/fake-bluesky';
import { FakeLinkedIn } from './testing/fake-linkedin';
import { FakeMastodon } from './testing/fake-mastodon';
import { DID, FakeXReader, MEDIA_LINK } from './testing/fake-platforms';
import { FakeX } from './testing/fake-x';
import { UpstreamPublishAdapter, type PlatformChecks, type UpstreamGateway } from './upstream.adapter';
import { xChecks } from './x.checks';

// the waits between two questions about the media
vi.mock('@gitroom/helpers/utils/timer', () => ({ timer: async () => undefined }));

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = async (path: string) => import(/* @vite-ignore */ path);

const DUE = new Date('2027-01-15T09:00:00.000Z');
const PICTURE = { path: 'https://files.example/a.png', alt: 'A mango seedling' };
const SECOND = { path: 'https://files.example/b.jpg' };
const VIDEO = { path: 'https://files.example/v.mp4', alt: 'People planting' };
let png: Buffer;

/** The real provider and the real gateway, with rows in memory. */
async function setup(platform: string, provider: object, checks: PlatformChecks, media: object[], renewed: string | false = false, content = 'Trees in Kenya') {
  const { UpstreamGatewayService } = await load('./upstream.gateway');
  Object.assign(provider, { readOrFetch: async () => png });
  const post = { id: 'post_t1', content, image: JSON.stringify(media), settings: '{}', deletedAt: null };
  const row = { id: 'int_1', internalId: platform === 'bluesky' ? DID : '1234', profile: 'owner', token: platform === 'x' ? 'oauth2:x-token-1' : 'li-token-1', refreshToken: 'r', providerIdentifier: platform, disabled: false, deletedAt: null };
  const gateway: UpstreamGateway = new UpstreamGatewayService(
    { publishSource: async () => ({ createdAt: new Date(DUE.getTime() - 3_600_000), post }) },
    { getIntegrationById: async () => ({ ...row }) },
    { getSocialIntegration: () => provider },
    { updateMedia: async (_id: string, list: unknown[]) => list },
    { refresh: async () => (renewed ? { accessToken: renewed } : false) },
  );
  const store = new MemoryPublishingStore();
  const clock = new FakeClock(DUE);
  const h = new SchedulerHarness(store, new AdapterRegistry([new UpstreamPublishAdapter(checks, gateway)]), clock);
  store.add(newTarget({ id: 't1', postId: 'post_t1', integrationId: 'int_1', platform, dueAt: DUE, approvalStatus: 'approved', approvedContentHash: approvalHash(approvedContentOf(post)) }));
  /** the owner connected the channel again, and pressed Retry */
  const reconnectAndRetry = async (token: string) => {
    row.token = token;
    clock.advance(60_000);
    await h.engine.retry('org_1', 't1', 'owner');
  };
  const renewTo = (token: string) => {
    renewed = token;
  };
  const go = async () => {
    await h.tick();
    await vi.waitFor(() => expect(h.running.size).toBe(0));
  };
  return { store, clock, go, reconnectAndRetry, renewTo, target: () => store.targets.get('t1')!, alert: () => store.alerts.map((a) => JSON.stringify(a)).join(' ') };
}

async function linkedin(media: object[], renewed: string | false = false) {
  const { LinkedinProvider } = await load('../../../integrations/social/linkedin.provider');
  const li = new FakeLinkedIn();
  vi.stubGlobal('fetch', li.fetch);
  return { li, ...(await setup('linkedin', new LinkedinProvider(), linkedinChecks(), media, renewed)) };
}

async function x(media: object[], opts: { content?: string; renewed?: string } = {}) {
  const { XProvider } = await load('../../../integrations/social/x.provider');
  const fake = new FakeX();
  vi.stubGlobal('fetch', fake.fetch);
  const reader = Object.assign(new FakeXReader(fake.platform), { token: () => fake.token });
  const s = await setup('x', Object.assign(new XProvider(), { getClient: async () => fake.client }), xChecks(reader), media, opts.renewed, opts.content);
  fake.clock = s.clock.get;
  return { x: fake, reader, ...s };
}

async function mastodon(media: object[], content?: string) {
  const { MastodonProvider } = await load('../../../integrations/social/mastodon.provider');
  vi.stubEnv('MASTODON_URL', 'https://mastodon.social');
  const ma = new FakeMastodon();
  vi.stubGlobal('fetch', ma.fetch);
  const s = await setup('mastodon', new MastodonProvider(), mastodonChecks(ma.fetch), media, false, content);
  ma.clock = s.clock.get;
  ma.token = 'li-token-1';
  return { ma, ...s };
}

async function bluesky(media: object[], content?: string) {
  const { BlueskyProvider } = await load('../../../integrations/social/bluesky.provider');
  const { AuthService } = await load('@gitroom/helpers/auth/auth.service');
  const { getSsrfSafeAxios } = await load('@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher');
  const bs = new FakeBluesky();
  vi.stubGlobal('fetch', bs.fetch);
  vi.spyOn(AuthService, 'fixedDecryption').mockReturnValue(JSON.stringify({ service: 'https://bsky.social', identifier: 'owner.bsky.social', password: 'p' }));
  vi.spyOn(getSsrfSafeAxios(), 'get').mockImplementation(async () => ({ data: png }));
  const s = await setup('bluesky', new BlueskyProvider(), blueskyChecks(bs.fetch), media, false, content);
  bs.clock = s.clock.get;
  return { bs, ...s };
}

beforeAll(async () => {
  await load('../../../integrations/social/linkedin.provider');
  await load('../../../integrations/social/x.provider');
  await load('./upstream.gateway');
  png = await sharp({ create: { width: 3000, height: 1500, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } }).png().toBuffer();
}, 120000);
beforeEach(() => {
  for (const how of ['log', 'warn', 'error'] as const) vi.spyOn(console, how).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('D-205 LinkedIn with pictures and video, against a stand-in LinkedIn', () => {
  it('AR-2.10 one picture goes out with its description, and the owner is asked to look because LinkedIn cannot be read', async () => {
    const s = await linkedin([PICTURE]);
    await s.go();
    expect(s.li.posts).toHaveLength(1);
    expect(s.li.posts[0].content).toEqual({ media: { id: 'urn:li:image:1', altText: 'A mango seedling' } });
    await s.go();
    expect(s.target()).toMatchObject({ state: 'needs_attention', permalink: expect.stringContaining('urn:li:share:1') });
  });

  it('AR-2.10 several pictures stay in order, each with its own description or none', async () => {
    const s = await linkedin([PICTURE, SECOND]);
    await s.go();
    expect(s.li.posts[0].content).toEqual({ multiImage: { images: [{ id: 'urn:li:image:1', altText: 'A mango seedling' }, { id: 'urn:li:image:2' }] } });
  });

  it('AR-2.10 every part of a video goes to its own address, and the upload is closed with LinkedIn\'s own token', async () => {
    const s = await linkedin([VIDEO]);
    await s.go();
    const MB = 1024 * 1024;
    expect(s.li.parts).toEqual([{ part: 0, bytes: 4 * MB }, { part: 1, bytes: 4 * MB }, { part: 2, bytes: MB }]);
    expect(s.li.finalized).toMatchObject({ uploadToken: 'upload-token', uploadedPartIds: ['etag-0', 'etag-1', 'etag-2'] });
    expect(s.li.posts[0].content).toEqual({ media: { id: 'urn:li:video:1' } });
  });

  it('AR-2.13 LinkedIn answers 500 to the post: it is called once, and a person looks', async () => {
    const s = await linkedin([PICTURE]);
    s.li.creates = [500];
    await s.go();
    s.clock.advance(11 * 60_000);
    await s.go();
    await s.go();
    expect(s.li.createCalls).toBe(1);
    expect(s.target().state).toBe('needs_attention');
  });

  it('AR-2.7 LinkedIn refuses the post: it failed, the person reads what LinkedIn said, and Retry sends it once', async () => {
    for (const status of [400, 403, 422]) {
      const s = await linkedin([PICTURE]);
      s.li.creates = [status];
      await s.go();
      expect(s.target().state).toBe('failed');
      expect(s.alert()).toMatch(status === 422 ? /Content is a duplicate/ : /Internal error/);
      expect(s.alert()).not.toMatch(/cannot tell/);
      await s.reconnectAndRetry('li-token-1');
      await s.go();
      expect(s.li.createCalls).toBe(2);
      expect(s.li.posts).toHaveLength(1);
    }
  });

  it('AR-2.13 an answer from LinkedIn that is no clear refusal stays unclear, and Retry is not offered as a way out', async () => {
    for (const answer of [408, 429, 503, 404, '<html>Bad request</html>']) {
      const s = await linkedin([]);
      s.li.creates = [answer];
      await s.go();
      expect(s.target().state).toBe('needs_attention');
      expect(s.alert()).toMatch(/cannot tell whether LinkedIn published (this post|it all the same)/);
      expect(s.alert()).not.toMatch(/rejected|if not, retry|retry later/i);
      expect(s.alert()).toMatch(/skip this post and write it again/);
      await s.reconnectAndRetry('li-token-1');
      await s.go();
      expect(s.li.createCalls).toBe(1);
    }
  });

  it('AR-2.7 an unclear answer still shows what LinkedIn said', async () => {
    const body = (status: number) => ({ status, message: 'Version 202401 is not active' });
    for (const [answer, said] of [
      [{ http: 404, body: body(404) }, /LinkedIn answered: \\"Version 202401 is not active\\"/],
      [{ http: 409, body: body(409) }, /Version 202401 is not active/],
      [{ http: 426, body: body(426) }, /Version 202401 is not active/],
      ['Request body too odd', /LinkedIn answered: \\"Request body too odd\\"/],
      ['<html>Bad request</html>', /LinkedIn answered with error 400/],
    ] as const) {
      const s = await linkedin([]);
      s.li.creates = [answer];
      await s.go();
      expect(s.target().state).toBe('needs_attention');
      expect(s.alert()).toMatch(said);
      expect(s.alert()).toMatch(/cannot tell whether LinkedIn published it all the same/);
      expect(s.alert()).not.toMatch(/rejected|<html/);
    }
  });

  it('AR-2.13 a 5xx is never believed, whatever status its body claims', async () => {
    const s = await linkedin([]);
    s.li.creates = [{ http: 502, body: { status: 400, message: 'Bad' } }];
    await s.go();
    expect(s.target().state).toBe('needs_attention');
    await s.reconnectAndRetry('li-token-1');
    await s.go();
    expect(s.li.createCalls).toBe(1);
  });

  it('AR-3.4 a text post meets a token that ran out: the person is asked to reconnect, and Retry makes exactly one post', async () => {
    const s = await linkedin([]);
    s.li.token = 'li-token-2';
    await s.go();
    expect(s.target().state).toBe('failed');
    expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
    await s.reconnectAndRetry('li-token-2');
    await s.go();
    await s.go();
    expect(s.li.posts).toHaveLength(1);
    expect(s.li.createCalls).toBe(1);
  });

  it('AR-2.13 the answer to the post is lost: never a second post', async () => {
    const s = await linkedin([PICTURE]);
    s.li.creates = ['drop'];
    await s.go();
    s.clock.advance(11 * 60_000);
    await s.go();
    await s.go();
    expect(s.li.posts).toHaveLength(1);
    expect(s.li.createCalls).toBe(1);
    expect(s.target().state).toBe('needs_attention');
  });

  it('AR-2.9 LinkedIn cannot process the video: nothing is posted and the reason is told', async () => {
    const s = await linkedin([VIDEO]);
    s.li.video = ['PROCESSING_FAILED'];
    await s.go();
    expect(s.li.createCalls).toBe(0);
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/video processing failed/);
  });

  it('AR-3.7 a token that ran out is renewed before anything is sent', async () => {
    const s = await linkedin([PICTURE], 'li-token-2');
    s.li.token = 'li-token-2';
    await s.go();
    expect(s.li.posts).toHaveLength(1);
  });

  it('AR-3.4 a 5xx that names a dead token: a person looks, and nothing is sent again', async () => {
    const s = await linkedin([]);
    s.li.creates = [{ http: 500, body: { status: 401, message: 'The token used in the request has expired' } }];
    await s.go();
    for (let i = 0; i < 3; i++) {
      s.clock.advance(6 * 60_000);
      await s.go();
    }
    expect(s.li.createCalls).toBe(1);
    expect(s.target().state).toBe('needs_attention');
  });
});

describe('D-205 X with pictures and video, against a stand-in X', () => {
  it('AR-2.10 a picture goes out as a JPEG in its own proportions, described, and is read back', async () => {
    const s = await x([PICTURE, SECOND]);
    await s.go();
    await s.go();
    expect(s.x.uploads.map((u) => [u.media_type, u.media_category])).toEqual([['image/jpeg', 'tweet_image'], ['image/jpeg', 'tweet_image']]);
    expect(await sharp(s.x.uploads[0].bytes).metadata()).toMatchObject({ format: 'jpeg', width: 2048, height: 1024 });
    expect(s.x.descriptions).toEqual({ m1: 'A mango seedling' });
    expect(s.x.tweets).toEqual([expect.objectContaining({ text: 'Trees in Kenya', media: { media_ids: ['m1', 'm2'] } })]);
    expect(s.target().state).toBe('verified');
  });

  it('AR-3.4 a text post meets a token that ran out: the person is asked to reconnect, and Retry makes exactly one post', async () => {
    const s = await x([]);
    s.x.token = 'x-token-2';
    await s.go();
    expect(s.target().state).toBe('failed');
    expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
    await s.reconnectAndRetry('oauth2:x-token-2');
    await s.go();
    await s.go();
    expect(s.x.tweets).toHaveLength(1);
  });

  it('AR-2.10 a video is attached only once X has processed it', async () => {
    const s = await x([VIDEO]);
    await s.go();
    expect(s.x.segments).toBe(3);
    expect(s.x.video).toEqual(['succeeded']);
    expect(s.x.tweets[0].media).toEqual({ media_ids: ['m1'] });
    expect(s.x.descriptions).toEqual({});
  });

  it('AR-2.13 the answer is lost: the post is found although X added a link to the picture, and is not sent again', async () => {
    const s = await x([PICTURE]);
    s.x.creates = ['drop'];
    await s.go();
    for (let i = 0; i < 3; i++) {
      s.clock.advance(11 * 60_000);
      await s.go();
    }
    expect(s.x.createCalls).toBe(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.13 X answers 500: one call, then X is asked, and only a post that is not there is sent again', async () => {
    const s = await x([PICTURE]);
    s.x.creates = [500];
    await s.go();
    expect(s.x.createCalls).toBe(1);
    expect(s.target().state).toBe('scheduled');
    s.clock.advance(11 * 60_000);
    await s.go();
    await s.go();
    expect(s.x.tweets).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  const HTML = { status: 503, body: '<html>Service Unavailable</html>', made: true };
  const JSON_503 = { status: 503, body: { title: 'Service Unavailable', status: 503, detail: 'Service Unavailable' }, made: true };
  it.each([
    ['a bare domain, an HTML 503', 'Visit treegens.org today', HTML],
    ['a bare domain, X\'s own 503', 'Visit treegens.org today', JSON_503],
    ['a bare domain, an empty 503', 'Visit treegens.org today', { ...HTML, body: '' }],
    ['a domain with a path and a full address', 'See beeverywhere.org/blog, or https://treegens.org/a?b=1&c=2.', HTML],
  ])('AR-2.13 X makes the post and answers an error (%s): the post is found, and there is one', async (_name, content, answer) => {
    const s = await x([], { content });
    s.x.creates = [answer];
    await s.go();
    for (let i = 0; i < 3; i++) {
      s.clock.advance(6 * 60_000);
      await s.go();
    }
    expect(s.x.tweets).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.13 X shortens something our list does not know as a link: a person looks, and nothing is sent again', async () => {
    const s = await x([], { content: 'Visit treegens.newending today' });
    s.reader.alsoLinks = /treegens\.newending/;
    s.x.creates = [HTML];
    await s.go();
    for (let i = 0; i < 3; i++) {
      s.clock.advance(6 * 60_000);
      await s.go();
    }
    expect(s.x.tweets).toHaveLength(1);
    expect(s.target().state).toBe('needs_attention');
  });

  it('AR-2.13 links are taken out before sending: the words that were really sent are compared', async () => {
    vi.stubEnv('STRIP_LINKS_FROM_X_POSTS', 'true');
    try {
      const s = await x([], { content: 'Visit treegens.org today' });
      s.x.creates = [HTML];
      await s.go();
      await s.go();
      expect(s.x.tweets).toEqual([expect.objectContaining({ text: 'Visit today' })]);
      expect(s.target().state).toBe('verified');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('AR-3.4 the token ran out before the post is looked up and read back: it is renewed, and the post is found', async () => {
    const s = await x([], { renewed: 'x-token-1' });
    s.x.creates = [HTML];
    s.reader.token = () => 'x-token-2';
    s.renewTo('oauth2:x-token-2');
    await s.go();
    await s.go();
    expect(s.x.tweets).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-3.4 a 5xx and a token that is really dead: the person gets the reconnect button, and Retry finds the post', async () => {
    const s = await x([]);
    s.x.creates = [HTML];
    s.reader.token = () => 'x-token-2';
    await s.go();
    expect(s.target().state).toBe('needs_attention');
    expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
    s.x.token = 'x-token-2';
    await s.reconnectAndRetry('oauth2:x-token-2');
    await s.go();
    await s.go();
    expect(s.x.tweets).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.9 a refused file or description stops the post, and nothing is sent', async () => {
    for (const refuse of [{ refusesUpload: 403 }, { refusesDescription: 400 }]) {
      const s = await x([PICTURE]);
      Object.assign(s.x, refuse);
      await s.go();
      expect(s.x.createCalls).toBe(0);
      expect(s.target().state).toBe('failed');
      if (refuse.refusesUpload) expect(s.alert()).toMatch(/not permitted to use this file/);
    }
  });

  it('AR-2.10 a dropped line or a busy X during the upload is tried again, because nothing was sent', async () => {
    for (const trouble of [{ dropsUpload: true }, { refusesUpload: 429 }, { refusesUpload: 503 }]) {
      const s = await x([PICTURE]);
      Object.assign(s.x, trouble);
      await s.go();
      expect(s.x.createCalls).toBe(0);
      expect(s.target().state).toBe('scheduled');
      s.x.refusesUpload = 0;
      s.clock.advance(11 * 60_000);
      await s.go();
      expect(s.x.tweets).toHaveLength(1);
    }
  });

  it('AR-2.13 a post with the same words but no picture is never taken for this one', async () => {
    const fake = new FakeX();
    fake.platform.create('Trees in Kenya', DUE);
    const lookup = xChecks(new FakeXReader(fake.platform)).lookup({ account: { internalId: '1', profile: 'o', token: 't' } as never, text: 'Trees in Kenya', since: DUE, files: ['a'] });
    expect((await lookup).kind).toBe('not_found');
  });

  it('D-214 the same words with another link and no picture are another post, also when ours has a picture', async () => {
    const ask = async (live: string, ours: string, withoutEntities = false) => {
      const fake = new FakeX();
      fake.platform.create(live, DUE);
      const reader = Object.assign(new FakeXReader(fake.platform), { withoutEntities });
      const r = await xChecks(reader).lookup({ account: { internalId: '1', profile: 'o', token: 't' } as never, text: ours, since: DUE, files: ['a'] });
      return r.kind === 'not_found' ? { kind: r.kind, certain: r.certain } : { kind: r.kind };
    };
    const unsure = { kind: 'not_found', certain: false };
    expect(await ask('Trees in Kenya https://other.org/a', 'Trees in Kenya')).toEqual(unsure);
    expect(await ask('Trees https://a.org https://b.org', 'Trees https://a.org')).toEqual(unsure);
    expect(await ask(`Trees https://b.org ${MEDIA_LINK}`, 'Trees https://a.org')).toEqual(unsure);
    // X did not say that the last link is the picture
    expect(await ask(`Trees in Kenya ${MEDIA_LINK}`, 'Trees in Kenya', true)).toEqual(unsure);
    expect(await ask(`Trees in Kenya ${MEDIA_LINK}`, 'Trees in Kenya')).toEqual({ kind: 'found' });
    expect(await ask(`Trees https://a.org ${MEDIA_LINK}`, 'Trees https://a.org')).toEqual({ kind: 'found' });
  });

  it('AR-2.13 a picture without words is never matched with another post', async () => {
    const fake = new FakeX();
    fake.platform.create(MEDIA_LINK, DUE);
    const lookup = xChecks(new FakeXReader(fake.platform)).lookup({ account: { internalId: '1', profile: 'o', token: 't' } as never, text: '', since: DUE, files: ['a'] });
    expect(await lookup).toMatchObject({ kind: 'not_found', certain: false });
  });
});

describe('D-227 Mastodon with pictures and video, against a stand-in server', () => {
  it('AR-2.10 pictures go out in order with their descriptions, and the post is read back', async () => {
    const s = await mastodon([PICTURE, SECOND]);
    await s.go();
    await s.go();
    expect(s.ma.uploads).toHaveLength(2);
    expect(s.ma.uploads.filter((u) => u.includes('A mango seedling'))).toHaveLength(1);
    expect(s.ma.statuses).toEqual([expect.objectContaining({ content: '<p>Trees in Kenya</p>', media_attachments: [{ id: expect.any(String) }, { id: expect.any(String) }] })]);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.10 a text post goes out as before', async () => {
    const s = await mastodon([]);
    await s.go();
    await s.go();
    expect(s.ma.statuses).toHaveLength(1);
    expect(s.target()).toMatchObject({ state: 'verified', permalink: 'https://mastodon.social/@owner/100' });
  });

  it('AR-2.10 a video is attached only once the server has worked through it', async () => {
    const s = await mastodon([VIDEO]);
    s.ma.working = 3;
    await s.go();
    expect(s.ma.working).toBeLessThan(0);
    expect(s.ma.createCalls).toBe(1);
  });

  it('AR-2.10 the server never finishes the video: nothing is posted, and it is tried again', async () => {
    const s = await mastodon([VIDEO]);
    s.ma.working = Infinity;
    await s.go();
    expect(s.ma.createCalls).toBe(0);
    expect(s.target().state).toBe('scheduled');
  });

  it('AR-2.13 the answer is lost: the post is found, and is not sent again', async () => {
    const s = await mastodon([PICTURE]);
    s.ma.creates = ['drop'];
    await s.go();
    for (let i = 0; i < 3; i++) {
      s.clock.advance(11 * 60_000);
      await s.go();
    }
    expect(s.ma.createCalls).toBe(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.13 a post that names somebody at another server is found too, and one that names their namesake is not taken for it', async () => {
    const ask = async (text: string, shown: string, ...accts: string[]) => {
      const http = async () => new Response(JSON.stringify([{ id: '1', url: 'https://mastodon.social/@owner/1', content: `<p>${shown}</p>`, created_at: DUE.toISOString(), media_attachments: [], mentions: accts.map((acct) => ({ acct })) }]));
      const r = await mastodonChecks(http).lookup({ account: { internalId: '1', profile: 'o', token: 't' }, text, since: DUE, files: [] });
      return r.kind === 'not_found' ? r.certain : r.kind;
    };
    expect(await ask('Thanks @friend@fosstodon.org!', 'Thanks @friend!', 'friend@fosstodon.org')).toBe('found');
    // the account's own capitals, its server left out at home, letters of any language
    expect(await ask('Hi @gargron@mastodon.social', 'Hi @Gargron', 'Gargron')).toBe('found');
    expect(await ask('Hi @bob@münchen.de', 'Hi @bob', 'bob@münchen.de')).toBe('found');
    expect(await ask('Hi @bob', 'Hi @bob', 'bob')).toBe('found');
    // somebody else of that name, one nobody found, and a post that is not there: never certain
    expect(await ask('Hi @bob@other.org', 'Hi @bob', 'bob')).toBe(false);
    expect(await ask('Hi @bob@a.org', 'Hi @bob@b.org')).toBe(false);
    expect(await ask('Hi @bob@a.org', 'Something else')).toBe(false);
    // an address of a mail or a profile is no mention
    expect(await ask('Mail me@trees.org or https://a.org/@bob', 'Something else')).toBe(true);
  });

  it('AR-2.10 the server is down while a file is sent: nothing is out, so it is tried again', async () => {
    const s = await mastodon([PICTURE]);
    s.ma.refusesUpload = 503;
    await s.go();
    expect(s.target().state).toBe('scheduled');
    s.ma.refusesUpload = 0;
    s.clock.advance(11 * 60_000);
    await s.go();
    expect(s.ma.statuses).toHaveLength(1);
  });

  it('AR-2.9 a refused file or post: nothing is out, and the person reads why', async () => {
    const file = await mastodon([PICTURE]);
    file.ma.refusesUpload = 422;
    await file.go();
    expect(file.ma.createCalls).toBe(0);
    expect(file.target().state).toBe('failed');
    const post = await mastodon([PICTURE]);
    post.ma.creates = [422];
    for (let i = 0; i < 3; i++) {
      await post.go();
      post.clock.advance(11 * 60_000);
    }
    expect(post.ma.statuses).toHaveLength(0);
    expect(post.ma.createCalls).toBe(1);
    expect(post.target().state).toBe('failed');
    expect(post.alert()).toMatch(/Text is not right/);
  });

  it('AR-3.4 a dead token: the person is asked to reconnect, and Retry makes exactly one post', async () => {
    const s = await mastodon([PICTURE]);
    s.ma.token = 'new';
    await s.go();
    expect(s.target().state).toBe('failed');
    expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
    await s.reconnectAndRetry('new');
    await s.go();
    await s.go();
    expect(s.ma.statuses).toHaveLength(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.13 the same words with other files are not taken for this post, and files without words never are', async () => {
    const ask = async (live: string, files: number, text: string, ours: string[]) => {
      const http = async () => new Response(JSON.stringify([{ id: '1', url: 'u', content: live, created_at: DUE.toISOString(), media_attachments: Array(files).fill({}) }]));
      const r = await mastodonChecks(http).lookup({ account: { internalId: '1', profile: 'o', token: 't' }, text, since: DUE, files: ours });
      return r.kind === 'not_found' ? [r.certain, !!r.never] : r.kind;
    };
    expect(await ask('<p>Trees</p>', 1, 'Trees', ['a'])).toBe('found');
    expect(await ask('<p>Trees</p>', 0, 'Trees', ['a'])).toEqual([false, false]);
    expect(await ask('<p>Trees</p>', 1, 'Trees', [])).toEqual([false, false]);
    expect(await ask('<p>Other</p>', 1, 'Trees', ['a'])).toEqual([true, false]);
    expect(await ask('', 1, '', ['a'])).toEqual([false, true]);
  });
});

describe('D-227 Bluesky with pictures and video, against a stand-in Bluesky', () => {
  it('AR-2.10 pictures go out in order with description and proportions, and the post is read back', async () => {
    const s = await bluesky([PICTURE, SECOND]);
    await s.go();
    await s.go();
    expect(s.bs.posts).toHaveLength(1);
    const ratio = { width: 3000, height: 1500 };
    expect(s.bs.posts[0]).toMatchObject({ text: 'Trees in Kenya', embed: { $type: 'app.bsky.embed.images', images: [{ alt: 'A mango seedling', aspectRatio: ratio }, { alt: '', aspectRatio: ratio }] } });
    expect(s.target().state).toBe('verified');
  });

  it('AR-4.3 a picture inside the limit is sent as it is, not made smaller', async () => {
    const before = png;
    const noise = (side: number) => sharp({ create: { width: side, height: side, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
    try {
      png = await noise(750);
      expect(png.length).toBeGreaterThan(1_000_000);
      expect(png.length).toBeLessThan(2_000_000);
      const s = await bluesky([PICTURE]);
      await s.go();
      expect(s.bs.pictures).toEqual([png.length]);
    } finally {
      png = before;
    }
  });

  it('AR-2.10 a text post goes out as before', async () => {
    const s = await bluesky([]);
    await s.go();
    await s.go();
    expect(s.bs.posts).toEqual([expect.not.objectContaining({ embed: expect.anything() })]);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.10 a video is attached only once Bluesky has worked through it, with its description', async () => {
    const s = await bluesky([VIDEO]);
    await s.go();
    await s.go();
    expect(s.bs.videoUploads).toBe(1);
    expect(s.bs.posts[0].embed).toMatchObject({ $type: 'app.bsky.embed.video', alt: 'People planting' });
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.10 a short trouble while the post is prepared: the same attempt goes on and makes one post', async () => {
    const s = await bluesky([PICTURE]);
    s.bs.refusesPicture = [502, 502];
    await s.go();
    expect([s.bs.createCalls, s.bs.posts.length]).toEqual([1, 1]);
    await s.go();
    expect(s.target().state).toBe('verified');
  });

  it.each([502, 0, 'all'] as const)('AR-2.9 trouble that stays while the post is prepared (%s): nothing was sent, and it is tried again by itself', async (trouble) => {
    const s = await bluesky([PICTURE]);
    // the whole line is down: the platform cannot be asked either, and does not have to be
    if (trouble === 'all') s.bs.down = true;
    else s.bs.refusesPicture = Array(100).fill(trouble);
    await s.go();
    expect(s.bs.createCalls).toBe(0);
    expect(s.target().state).toBe('scheduled');
    expect(JSON.stringify(s.store.attempts.at(-1))).not.toMatch(/may still appear|cannot tell/);
    s.bs.refusesPicture = [];
    s.bs.down = false;
    s.clock.advance(11 * 60_000);
    await s.go();
    expect(s.bs.posts).toHaveLength(1);
  });

  it.each([
    [{ message: 'Input buffer contains unsupported image format' }, 'permanent'],
    [{ message: 'Request failed', status: 404, code: 'ERR_BAD_REQUEST' }, 'permanent'],
    [{ message: 'fetch failed', status: 1 }, 'transient'],
    [{ message: 'connect ECONNREFUSED', code: 'ECONNREFUSED' }, 'transient'],
    [{ message: 'Service Unavailable', status: 503 }, 'transient'],
    [{ message: 'Too many', status: 429 }, 'transient'],
  ])('AR-2.9 a Bluesky post that could not be prepared (%j) was never sent: %s', async (why, kind) => {
    const { BadBody } = await load('../../../integrations/social.abstract');
    const err = new BadBody('bluesky', JSON.stringify({ ...why, prepared: false }), {}, 'Could not prepare the post for Bluesky');
    expect(blueskyChecks(fetch).failure!(err, true)).toMatchObject({ class: kind, mayHavePosted: false });
  });

  it('AR-2.9 Bluesky takes no video from this account: it is sent once, nothing is posted, and the person reads why', async () => {
    const s = await bluesky([VIDEO]);
    s.bs.refusesVideo = { status: 400, error: 'unconfirmed_email', message: 'Please confirm your email to upload videos' };
    await s.go();
    expect([s.bs.videoUploads, s.bs.createCalls]).toEqual([1, 0]);
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/confirm your email/);
  });

  it('AR-2.10 the video service is down for a moment: nothing was sent, so it is tried again', async () => {
    const s = await bluesky([VIDEO]);
    s.bs.refusesVideo = { status: 503, error: 'Unavailable', message: 'Try later' };
    await s.go();
    expect(s.target().state).toBe('scheduled');
    s.bs.refusesVideo = null;
    s.clock.advance(11 * 60_000);
    await s.go();
    expect(s.bs.posts).toHaveLength(1);
  });

  it.each(['drop', 'page'] as const)('AR-2.13 the answer is lost (%s): the post is found, and is not sent again', async (how) => {
    const s = await bluesky([PICTURE]);
    s.bs.creates = [how];
    await s.go();
    for (let i = 0; i < 3; i++) {
      s.clock.advance(11 * 60_000);
      await s.go();
    }
    expect(s.bs.createCalls).toBe(1);
    expect(s.target().state).toBe('verified');
  });

  it('AR-2.9 a refused post: one call, nothing is out, and it ends as failed', async () => {
    const s = await bluesky([PICTURE]);
    s.bs.creates = [400];
    for (let i = 0; i < 3; i++) {
      await s.go();
      s.clock.advance(11 * 60_000);
    }
    expect([s.bs.createCalls, s.bs.posts.length]).toEqual([1, 0]);
    expect(s.target().state).toBe('failed');
    expect(s.alert()).toMatch(/Record is not right/);
  });

  it('AR-3.4 the app password is gone: the person is asked to reconnect, and nothing is sent', async () => {
    for (const media of [[VIDEO], [PICTURE]]) {
      const s = await bluesky(media);
      s.bs.refusesLogin = true;
      await s.go();
      expect(s.bs.createCalls).toBe(0);
      expect(s.target().state).toBe('failed');
      expect(s.store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
    }
  });

  it('AR-2.13 the same words with other files are not taken for this post, and files without words never are', async () => {
    const ask = async (text: string, embed: object | undefined, files: string[]) => {
      const bs = new FakeBluesky();
      bs.posts.push({ text, createdAt: DUE.toISOString(), ...(embed ? { embed } : {}) } as never);
      const r = await blueskyChecks(bs.fetch).lookup({ account: { internalId: DID, profile: 'o', token: 't' }, text, since: DUE, files });
      return r.kind === 'not_found' ? [r.certain, !!r.never] : r.kind;
    };
    expect(await ask('Trees', { images: [{}] }, ['a'])).toBe('found');
    expect(await ask('Trees', { video: {} }, ['a'])).toBe('found');
    expect(await ask('Trees', undefined, ['a'])).toEqual([false, false]);
    expect(await ask('Trees', { images: [{}] }, [])).toEqual([false, false]);
    expect(await ask('', { images: [{}] }, ['a'])).toEqual([false, true]);
  });
});

describe('D-214 an X article, whose draft and publication are each made once', () => {
  const run = async (answers: { draft: number; publish?: number }) => {
    const { XProvider } = await load('../../../integrations/social/x.provider');
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const step = String(input).endsWith('/publish') ? 'publish' : 'draft';
      calls.push(step);
      const status = answers[step] ?? 200;
      return new Response(status === 200 ? JSON.stringify({ data: step === 'draft' ? { id: 'd1' } : { post_id: '77' } }) : '{}', { status });
    });
    const pending = { attempting: true, confirmed: true, message: '<p>Trees</p>', mediaIds: [], settings: { post_type: 'article', article_title: 'Trees', article_status: 'published' } };
    const end = await new XProvider().finalizePost('oauth2:x-token-1', pending, { profile: 'owner' }).catch((e: Error) => e);
    return { calls, end };
  };

  it.each([500, 503, 429])('D-214 a %s on the draft makes no second draft', async (status) => {
    const { calls, end } = await run({ draft: status });
    expect(calls).toEqual(['draft']);
    expect(end).toBeInstanceOf(Error);
  });

  it.each([500, 503, 429])('D-214 a %s on publishing does not publish a second time', async (status) => {
    const { calls, end } = await run({ draft: 200, publish: status });
    expect(calls).toEqual(['draft', 'publish']);
    expect(end).toBeInstanceOf(Error);
    if (status >= 500) expect(end.message).toMatch(/may be live.*before you post again/);
  });

  it('D-214 when all goes well the article is there', async () => {
    expect((await run({ draft: 200 })).end).toMatchObject({ status: 'completed', postId: '77' });
  });
});

describe('D-205 the Calendar composer, for LinkedIn and X', () => {
  const providers = async () => {
    const { LinkedinProvider } = await load('../../../integrations/social/linkedin.provider');
    const { XProvider } = await load('../../../integrations/social/x.provider');
    return { linkedin: new LinkedinProvider(), x: new XProvider() };
  };

  it('AR-0.2 a description that is too long is refused when the post is saved, with the number', async () => {
    const p = await providers();
    const media = (length: number) => [[{ path: PICTURE.path, alt: 'a'.repeat(length) }]];
    expect(await p.x.checkValidity(media(1001), {})).toMatch(/1001 characters.*1000/);
    expect(await p.linkedin.checkValidity(media(4087), {})).toMatch(/4087 characters.*4086/);
    expect(await p.x.checkValidity(media(1000), {})).toBe(true);
    expect(await p.linkedin.checkValidity(media(4086), {})).toBe(true);
    // the description of a video is not sent
    expect(await p.x.checkValidity([[{ path: VIDEO.path, alt: 'a'.repeat(1001) }]], {})).toBe(true);
  });

  it('AR-2.9 a post queued before that check still goes out, its description shortened between two words', async () => {
    const long = 'word '.repeat(1000).trim();
    const l = await linkedin([{ path: PICTURE.path, alt: long }]);
    await l.go();
    expect(l.li.posts[0].content?.media?.altText).toBe('word '.repeat(817).trim());
    const s = await x([{ path: PICTURE.path, alt: long }]);
    await s.go();
    expect(s.x.descriptions.m1).toBe('word '.repeat(200).trim());
  });

  it('AR-2.13 a comment is sent once, whatever the platform answers', async () => {
    const p = await providers();
    const { FacebookProvider } = await load('../../../integrations/social/facebook.provider');
    const post = [{ id: 'c', message: 'Hi', settings: {}, media: [] }];
    for (const provider of [Object.assign(p.x, { getClient: async () => ({}) }), p.linkedin, new FacebookProvider()]) {
      const calls = vi.fn(async () => new Response('', { status: 500 }));
      vi.stubGlobal('fetch', calls);
      await expect(provider.comment('1', '2', undefined, 'oauth2:token', post, { profile: 'owner' })).rejects.toThrow(/may be live/);
      expect(calls).toHaveBeenCalledTimes(1);
    }
  });

  it('AR-2.13 a 5xx on the publishing call says that the post may be live', async () => {
    const p = await providers();
    const li = new FakeLinkedIn();
    li.creates = [503];
    vi.stubGlobal('fetch', li.fetch);
    await expect(p.linkedin.finalizePost('li-token-1', { attempting: true, confirmed: true, authorId: '1', message: 'Hi', mediaIds: [], postType: 'personal' }, {})).rejects.toThrow(/may be live.*before you post again/);
    const fake = new FakeX();
    fake.creates = [503];
    vi.stubGlobal('fetch', fake.fetch);
    await expect(p.x.finalizePost('oauth2:x-token-1', { attempting: true, confirmed: true, message: 'Hi', mediaIds: [] }, {})).rejects.toThrow(/may be live.*before you post again/);
  });
});
