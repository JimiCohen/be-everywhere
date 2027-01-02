import { describe, expect, it, vi } from 'vitest';
import { AdapterRegistry, type PublishRequest } from '../adapter';
import { approvalHash, approvedContentOf } from '../approval';
import { FakeClock, SchedulerHarness } from '../testing/harness';
import { MemoryPublishingStore, newTarget } from '../testing/memory.store';
import { blueskyChecks, blueskyPermalink } from './bluesky.checks';
import { linkedinChecks } from './linkedin.checks';
import { mastodonChecks } from './mastodon.checks';
import { telegramChecks, telegramMessage } from './telegram.checks';
import { htmlToText, sameText, UpstreamPublishAdapter } from './upstream.adapter';
import { xChecks, xMessage } from './x.checks';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import {
  DID,
  FakeGateway,
  FakeHttp,
  FakePlatform,
  FakeXReader,
  PDS,
  account,
  blueskyHttp,
  blueskyUri,
  didDocument,
} from './testing/fake-platforms';

const SINCE = new Date('2027-01-15T08:00:00Z');
const DUE = '2027-01-15T09:00:00.000Z';
const req = (over: Partial<PublishRequest> = {}): PublishRequest => ({
  targetId: 't1',
  organizationId: 'org_1',
  integrationId: 'int_1',
  postId: 'post_t1',
  idempotencyKey: 'idem_t1',
  approvedContentHash: null,
  ...over,
});
const ctx = (text = 'Hello world', over = {}) => ({ account: account(over), text, since: SINCE });

describe('generic upstream adapter', () => {
  const platform = new FakePlatform();
  const gw = () => {
    const g = new FakeGateway(platform, (p) => ({ postId: blueskyUri(p.id), releaseURL: `https://bsky.app/profile/${DID}/post/${p.id}` }));
    g.setSource('post_t1');
    return g;
  };

  it('AR-2.10 publish returns the platform ID and its URL as the permalink', async () => {
    const g = gw();
    const r = await new UpstreamPublishAdapter(blueskyChecks(new FakeHttp().fetch), g).publish(req());
    expect(r.kind).toBe('published');
    if (r.kind !== 'published') return;
    expect(r.externalId).toMatch(/^at:\/\//);
    expect(r.permalink).toContain('https://bsky.app/profile/');
    expect(g.postCalls[0].message).toBe('Hello world');
  });

  it('AR-5.3 the adapter refuses to send content whose hash differs from the approval', async () => {
    const g = gw();
    const approved = approvalHash(approvedContentOf({ content: 'Hello world', image: '[]', settings: '{}' }));
    const a = new UpstreamPublishAdapter(blueskyChecks(new FakeHttp().fetch), g);
    expect(await a.contentHash(req())).toBe(approved);
    g.setSource('post_t1', { content: 'Hello world, edited' });
    const r = await a.publish(req({ approvedContentHash: approved }));
    expect(r.kind === 'failed' && r.failure.raw.code).toBe('content_changed');
    expect(g.postCalls).toHaveLength(0);
  });

  it('AR-5.3 a post deleted in the calendar is never sent, and its hash cannot be read', async () => {
    const g = gw();
    g.setSource('post_t1', { deleted: true });
    const a = new UpstreamPublishAdapter(blueskyChecks(new FakeHttp().fetch), g);
    const r = await a.publish(req());
    expect(r.kind === 'failed' && r.failure.raw.code).toBe('post_deleted');
    await expect(a.contentHash(req())).rejects.toThrow(/deleted/);
    expect(g.postCalls).toHaveLength(0);
  });

  it('AR-2.9 upstream errors map to classes: refresh token asks for a reconnect, a dropped socket may have posted', async () => {
    const g = gw();
    const a = new UpstreamPublishAdapter(blueskyChecks(new FakeHttp().fetch), g);
    g.next = async () => {
      throw Object.assign(new Error('Invalid token'), { type: 'refresh_token' });
    };
    const r1 = await a.publish(req());
    expect(r1.kind === 'failed' && r1.failure.reconnect).toBe(true);
    g.next = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    };
    const r2 = await a.publish(req());
    expect(r2.kind === 'failed' && r2.failure.mayHavePosted).toBe(true);
    g.next = async () => {
      throw Object.assign(new Error('Bluesky rejected the post, nothing was published, please check the content and try again'), {
        type: 'bad_body',
        details: [{ json: JSON.stringify({ error: 'InvalidRequest', message: 'Record is not right' }) }],
      });
    };
    const r3 = await a.publish(req());
    expect(r3.kind === 'failed' && r3.failure.class).toBe('permanent');
    expect(r3.kind === 'failed' && r3.failure.mayHavePosted).toBe(false);
  });

  it('AR-2.13 a provider that returns no post ID counts as "may have posted"', async () => {
    const g = gw();
    g.next = async () => ({ postId: '', releaseURL: '' });
    const r = await new UpstreamPublishAdapter(blueskyChecks(new FakeHttp().fetch), g).publish(req());
    expect(r.kind === 'failed' && r.failure.mayHavePosted).toBe(true);
  });

  it('AR-8.5 the account token never appears in a lookup or verify result', async () => {
    const p = new FakePlatform();
    p.create('Hello world', new Date('2027-01-15T09:00:00Z'));
    const g = new FakeGateway(p, (x) => ({ postId: blueskyUri(x.id), releaseURL: '' }));
    g.setSource('post_t1');
    const a = new UpstreamPublishAdapter(blueskyChecks(blueskyHttp(p).fetch), g);
    const results = JSON.stringify([await a.lookup(req()), await a.verify({ ...req(), externalId: blueskyUri('1') })]);
    expect(results).not.toContain('secret-token');
  });
});

describe('text matching', () => {
  it('matches across re-rendered line breaks and Unicode forms', () => {
    expect(sameText('Line one\n\nLine two', 'Line one Line two')).toBe(true);
    expect(sameText('Café', 'Café')).toBe(true);
    expect(sameText('Hello', 'Hello!')).toBe(false);
  });
  it('two links are two texts: only the X check takes them for the same', () => {
    expect(sameText('Read https://example.com/a', 'Read https://t.co/xyz')).toBe(false);
  });
  it('turns Mastodon status HTML back into the text that was sent', () => {
    expect(htmlToText('<p>Tom &amp; Jerry</p><p>Second<br />line <a href="https://e.com"><span class="invisible">https://</span>e.com</a></p>')).toBe(
      'Tom & Jerry\n\nSecond\nline https://e.com',
    );
  });
});

describe('Bluesky checks (BS)', () => {
  it('AR-2.13 lookup finds a post made since scheduling in the account repository on its PDS', async () => {
    const p = new FakePlatform();
    p.create('Older post', new Date('2027-01-14T09:00:00Z'));
    p.create('Hello world', new Date('2027-01-15T09:00:05Z'));
    const http = blueskyHttp(p);
    const r = await blueskyChecks(http.fetch).lookup(ctx());
    expect(r.kind).toBe('found');
    if (r.kind === 'found') expect(r.permalink).toBe(blueskyPermalink(DID, r.externalId));
    expect(http.calls[0]).toBe(`GET https://plc.directory/${encodeURIComponent(DID)}`);
    expect(http.calls[1]).toContain(`${PDS}/xrpc/com.atproto.repo.listRecords?repo=`);
    expect(http.calls.join()).not.toContain('[auth]');
  });

  it('AR-2.13 absence is certain when the newest-first page reaches back past the scheduling time', async () => {
    const p = new FakePlatform();
    p.create('Older post', new Date('2027-01-14T09:00:00Z'));
    const r = await blueskyChecks(blueskyHttp(p).fetch).lookup(ctx());
    expect(r).toMatchObject({ kind: 'not_found', certain: true });
  });

  it('AR-2.13 absence is not certain when there are more pages and the order is not newest first', async () => {
    const http = new FakeHttp()
      .on('https://plc.directory/', { status: 200, body: didDocument })
      .on(`${PDS}/xrpc/com.atproto.repo.listRecords`, {
        status: 200,
        body: {
          cursor: '3k2',
          records: [
            { uri: blueskyUri('1'), value: { text: 'a', createdAt: '2023-01-01T00:00:00Z' } },
            { uri: blueskyUri('2'), value: { text: 'b', createdAt: '2023-02-01T00:00:00Z' } },
          ],
        },
      });
    expect(await blueskyChecks(http.fetch).lookup(ctx())).toMatchObject({ kind: 'not_found', certain: false });
  });

  it('AR-2.9 a PDS rate limit is not proof of absence and keeps the raw answer', async () => {
    const http = new FakeHttp()
      .on('https://plc.directory/', { status: 200, body: didDocument })
      .on(`${PDS}/xrpc/`, { status: 429, body: { error: 'RateLimitExceeded', message: 'Rate Limit Exceeded' }, headers: { 'retry-after': '30' } });
    const r = await blueskyChecks(http.fetch).lookup(ctx());
    expect(r).toMatchObject({ kind: 'not_found', certain: false, raw: { httpStatus: 429, retryAfterSec: 30 } });
  });

  it('AR-2.10 verify fetches the post from the public AppView and returns its bsky.app permalink', async () => {
    const p = new FakePlatform();
    p.create('Hello world', new Date('2027-01-15T09:00:05Z'));
    const r = await blueskyChecks(blueskyHttp(p).fetch).verify(ctx(), blueskyUri('1'));
    expect(r).toMatchObject({ kind: 'live', permalink: `https://bsky.app/profile/${DID}/post/3laaaaaaaaaa1` });
  });

  it('AR-2.10 a post the AppView has not indexed yet stays pending', async () => {
    const r = await blueskyChecks(blueskyHttp(new FakePlatform()).fetch).verify(ctx(), blueskyUri('9'));
    expect(r.kind).toBe('pending');
  });
});

describe('Mastodon checks (MA)', () => {
  const INSTANCE = 'https://mastodon.example';
  const status = (id: string, html: string, at: string) => ({ id, created_at: at, content: html, url: `${INSTANCE}/@owner/${id}`, visibility: 'public' });

  it('AR-2.13 lookup reads public statuses without the token and matches the rendered HTML', async () => {
    const http = new FakeHttp().on(`${INSTANCE}/api/v1/accounts/`, {
      status: 200,
      body: [status('113', '<p>Hello &amp; welcome</p><p>Second line</p>', '2027-01-15T09:00:04.000Z'), status('110', '<p>old</p>', '2027-01-10T09:00:00.000Z')],
    });
    const r = await mastodonChecks(http.fetch, () => INSTANCE).lookup(ctx('Hello & welcome\n\nSecond line', { internalId: '109' }));
    expect(r).toMatchObject({ kind: 'found', externalId: '113', permalink: `${INSTANCE}/@owner/113` });
    expect(http.calls[0]).toBe(`GET ${INSTANCE}/api/v1/accounts/109/statuses?limit=40&exclude_reblogs=true`);
  });

  it('AR-2.13 absence is certain when the newest-first page reaches back past scheduling', async () => {
    const http = new FakeHttp().on(`${INSTANCE}/api/v1/accounts/`, { status: 200, body: [status('110', '<p>old</p>', '2027-01-10T09:00:00.000Z')] });
    expect(await mastodonChecks(http.fetch, () => INSTANCE).lookup(ctx())).toMatchObject({ kind: 'not_found', certain: true });
  });

  it('AR-2.9 an instance that refuses unauthenticated reads gives an uncertain answer, not a false absence', async () => {
    const http = new FakeHttp().on(`${INSTANCE}/api/v1/`, { status: 401, body: { error: 'This API requires an authenticated user' } });
    expect(await mastodonChecks(http.fetch, () => INSTANCE).lookup(ctx())).toMatchObject({ kind: 'not_found', certain: false, raw: { httpStatus: 401 } });
  });

  it('AR-2.10 verify reads the status and stores its url', async () => {
    const http = new FakeHttp().on(`${INSTANCE}/api/v1/statuses/113`, { status: 200, body: status('113', '<p>Hi</p>', '2027-01-15T09:00:04.000Z') });
    expect(await mastodonChecks(http.fetch, () => INSTANCE).verify(ctx(), '113')).toMatchObject({ kind: 'live', permalink: `${INSTANCE}/@owner/113` });
    const missing = new FakeHttp().on(`${INSTANCE}/api/v1/statuses/`, { status: 404, body: { error: 'Record not found' } });
    expect((await mastodonChecks(missing.fetch, () => INSTANCE).verify(ctx(), '113')).kind).toBe('pending');
  });
});

describe('X checks (X)', () => {
  it('AR-2.13 lookup reads posts since scheduling and matches through t.co links and escaped ampersands', async () => {
    const p = new FakePlatform();
    p.create('Tom & Jerry https://example.com/long/path', new Date('2027-01-15T09:00:03Z'));
    const reader = new FakeXReader(p);
    const r = await xChecks(reader).lookup(ctx('Tom & Jerry https://example.com/long/path', { profile: 'owner' }));
    expect(r).toMatchObject({ kind: 'found', externalId: '1', permalink: 'https://x.com/owner/status/1' });
    expect(reader.calls).toEqual(['timeline since 2027-01-15T07:58:00.000Z max 20']);
  });

  it('D-214 the same words with another link are another post: not ours, and a person looks before anything is sent again', async () => {
    const at = new Date('2027-01-15T09:00:03Z');
    const ask = async (live: string, ours: string, withoutEntities = false) => {
      const p = new FakePlatform();
      p.create(live, at);
      const reader = Object.assign(new FakeXReader(p), { withoutEntities });
      const r = await xChecks(reader).lookup(ctx(ours, { profile: 'owner' }));
      return r.kind === 'not_found' ? { kind: r.kind, certain: r.certain } : { kind: r.kind };
    };
    const unsure = { kind: 'not_found', certain: false };
    expect(await ask('New on the blog https://treegens.org/a', 'New on the blog https://treegens.org/b')).toEqual(unsure);
    expect(await ask('Read https://treegens.org/a?id=1', 'Read https://treegens.org/a?id=2')).toEqual(unsure);
    expect(await ask('One https://a.org two https://b.org', 'One https://b.org two https://a.org')).toEqual(unsure);
    // X did not say where the link leads
    expect(await ask('Read https://treegens.org/a', 'Read https://treegens.org/a', true)).toEqual(unsure);
    // the same address, written another way
    for (const [live, ours] of [['Visit treegens.org today', 'Visit treegens.org today'], ['Read http://Treegens.org/', 'Read https://treegens.org'], ['See https://treegens.org/a?b=1&c=2', 'See https://treegens.org/a?b=1&c=2']]) expect(await ask(live, ours)).toEqual({ kind: 'found' });
  });

  it('D-214 the real reader asks X where the links lead', async () => {
    const { TwitterApi } = await import('twitter-api-v2');
    const { TwitterApiXReader } = await import('./x.reader');
    const get = vi.spyOn(Object.getPrototypeOf(new TwitterApi('t').v2), 'get').mockResolvedValue({ data: {} } as never);
    try {
      await new TwitterApiXReader().timeline(account({ token: 'oauth2:t' }), new Date(), 20);
      expect(get.mock.calls[0][1]).toMatchObject({ 'tweet.fields': 'entities' });
    } finally {
      get.mockRestore();
    }
  });

  it('AR-2.13 no post since scheduling and no next page: certainly absent; with a next page: not certain', async () => {
    const reader = new FakeXReader(new FakePlatform());
    expect(await xChecks(reader).lookup(ctx())).toMatchObject({ kind: 'not_found', certain: true });
    reader.nextToken = '7140dibdnow9c7btw3w29grvxfcgvpb9n9coehpk7xz5i';
    const p = new FakePlatform();
    p.create('something else', new Date('2027-01-15T09:00:00Z'));
    const r2 = new FakeXReader(p);
    r2.nextToken = 'abc';
    expect(await xChecks(r2).lookup(ctx())).toMatchObject({ kind: 'not_found', certain: false });
  });

  it('AR-2.9 a rate-limited read is never taken as absence', async () => {
    const reader = new FakeXReader(new FakePlatform());
    reader.status = 429;
    expect(await xChecks(reader).lookup(ctx())).toMatchObject({ kind: 'not_found', certain: false, raw: { httpStatus: 429 } });
  });

  it('AR-2.10 verify reads the post by ID; a "Not Found Error" body stays pending', async () => {
    const p = new FakePlatform();
    p.create('Hello world', new Date('2027-01-15T09:00:03Z'));
    const reader = new FakeXReader(p);
    expect(await xChecks(reader).verify(ctx('Hello world', { profile: 'owner' }), '1')).toMatchObject({ kind: 'live', permalink: 'https://x.com/owner/status/1' });
    expect((await xChecks(reader).verify(ctx(), '99')).kind).toBe('pending');
  });
});

describe('LinkedIn and Telegram (cannot be read back)', () => {
  it('AR-2.13 lookups are never certain, so an interrupted send goes to the owner instead of a resend', async () => {
    expect(await linkedinChecks().lookup(ctx())).toMatchObject({ kind: 'not_found', certain: false });
    expect(await telegramChecks().lookup(ctx())).toMatchObject({ kind: 'not_found', certain: false });
  });

  it('AR-2.10 a published LinkedIn post is unverifiable, with its feed permalink for the owner', async () => {
    const r = await linkedinChecks().verify(ctx(), 'urn:li:share:7212345678901234567');
    expect(r).toMatchObject({ kind: 'unverifiable', permalink: 'https://www.linkedin.com/feed/update/urn:li:share:7212345678901234567/' });
  });

  it('AR-2.10 a sent Telegram message is unverifiable', async () => {
    expect((await telegramChecks().verify(ctx(), '42')).kind).toBe('unverifiable');
  });

  it('AR-0.2 Telegram text is escaped for the HTML parse mode, so the message arrives exactly as written', () => {
    expect(telegramMessage('Tom & Jerry <3 > 2')).toBe('Tom &amp; Jerry &lt;3 &gt; 2');
  });
});

/** what upstream's X provider does to the message before sending it (x.provider.ts toTweetText) */
const xProvider = (m: string) => stripHtmlValidation('normal', m, true, false, !/<\/?[a-z][\s\S]*>/i.test(m));

describe('AR-0.2 the provider receives exactly the approved text', () => {
  const texts = ['use the <b> tag', 'a <b and c> d', 'Tom & Jerry &amp; co', 'line one\nline two', 'two\n\nblank', '**not bold** _y_', '@someone #tag https://x.com/a?b=1&c=2', 'emoji \u{1F389} done', '1 < 2 > 0'];

  it.each(texts)('X: %j survives upstream\'s HTML flattening unchanged', (text) => {
    // the same call upstream's X provider makes on the message (x.provider.ts toTweetText)
    expect(xProvider(xMessage(text))).toBe(text);
  });
});

describe('engine with real adapters', () => {
  const DUE_AT = new Date(DUE);

  function setup() {
    const store = new MemoryPublishingStore();
    const clock = new FakeClock(new Date(DUE));
    const bsky = new FakePlatform();
    const x = new FakePlatform();
    const bGw = new FakeGateway(bsky, (p) => ({ postId: blueskyUri(p.id), releaseURL: `https://bsky.app/profile/${DID}/post/${p.id}` }));
    const xGw = new FakeGateway(x, (p) => ({ postId: p.id, releaseURL: `https://twitter.com/owner/status/${p.id}` }), account({ internalId: '1234', profile: 'owner' }), xProvider);
    const liGw = new FakeGateway(new FakePlatform(), (p) => ({ postId: `urn:li:share:${p.id}`, releaseURL: `https://www.linkedin.com/feed/update/urn:li:share:${p.id}` }));
    for (const g of [bGw, xGw, liGw]) g.clock = clock.get;
    const adapters = new AdapterRegistry([
      new UpstreamPublishAdapter(blueskyChecks(blueskyHttp(bsky).fetch), bGw),
      new UpstreamPublishAdapter(xChecks(new FakeXReader(x)), xGw),
      new UpstreamPublishAdapter(linkedinChecks(), liGw),
    ]);
    const h = new SchedulerHarness(store, adapters, clock);
    return { store, clock, bsky, x, bGw, xGw, liGw, h };
  }

  it('AR-2.12 one target failing does not block the others; the readable ones reach verified', async () => {
    const s = setup();
    s.bGw.setSource('post_b');
    s.xGw.setSource('post_x');
    s.liGw.setSource('post_l');
    s.xGw.next = async () => {
      throw Object.assign(new Error('Your post is too long'), { type: 'bad_body' });
    };
    s.store.add(
      newTarget({ id: 'b', postId: 'post_b', platform: 'bluesky', dueAt: DUE_AT }),
      newTarget({ id: 'x', postId: 'post_x', platform: 'x', dueAt: DUE_AT }),
      newTarget({ id: 'l', postId: 'post_l', platform: 'linkedin', dueAt: DUE_AT }),
    );
    await s.h.tick();
    expect(s.store.targets.get('b')!.state).toBe('verified');
    expect(s.store.targets.get('b')!.permalink).toContain('https://bsky.app/profile/');
    // X refused the call that publishes: whether a post is out there is for a person to see (D-205)
    expect(s.store.targets.get('x')!.state).toBe('needs_attention');
    expect(s.store.attempts.find((a) => a.targetId === 'x')!.reason).toContain('Your post is too long');
    // LinkedIn cannot be read back: waiting for the owner, link stored, never "verified"
    expect(s.store.targets.get('l')!.state).toBe('needs_attention');
    expect(s.store.targets.get('l')!.permalink).toContain('linkedin.com/feed/update/');
  });

  it('AR-2.13 the worker dies after Bluesky created the post: the lease expires, the lookup finds it, no second post', async () => {
    const s = setup();
    s.bGw.setSource('post_b', { since: new Date('2027-01-15T08:00:00Z') });
    s.bGw.createThenHang();
    s.store.add(newTarget({ id: 'b', postId: 'post_b', platform: 'bluesky', dueAt: DUE_AT }));
    await s.h.tick();
    expect(s.bsky.posts).toHaveLength(1);
    s.h.restartWorker();
    s.clock.advance(11 * 60_000);
    await s.h.tick();
    await s.h.tick();
    expect(s.bsky.posts).toHaveLength(1);
    expect(s.store.targets.get('b')!.state).toBe('verified');
    expect(s.bGw.postCalls).toHaveLength(1);
  });

  it('AR-2.13 the worker dies after X created the post: the timeline lookup finds it, X is not called twice', async () => {
    const s = setup();
    s.xGw.setSource('post_x', { content: 'Read this https://example.com/a' });
    s.xGw.createThenHang();
    s.store.add(newTarget({ id: 'x', postId: 'post_x', platform: 'x', dueAt: DUE_AT }));
    await s.h.tick();
    s.h.restartWorker();
    s.clock.advance(11 * 60_000);
    await s.h.tick();
    expect(s.x.posts).toHaveLength(1);
    expect(['published', 'verified']).toContain(s.store.targets.get('x')!.state);
  });

  it('AR-2.13 the worker dies after LinkedIn got the post: no lookup is possible, so the owner is asked, never a resend', async () => {
    const s = setup();
    s.liGw.setSource('post_l');
    const li = new FakePlatform();
    s.liGw.next = async (_r, m) => {
      li.create(m, s.clock.get());
      return new Promise(() => undefined);
    };
    s.store.add(newTarget({ id: 'l', postId: 'post_l', platform: 'linkedin', dueAt: DUE_AT }));
    await s.h.tick();
    s.h.restartWorker();
    s.clock.advance(11 * 60_000);
    await s.h.tick();
    await s.h.tick();
    expect(s.store.targets.get('l')!.state).toBe('needs_attention');
    expect(s.liGw.postCalls).toHaveLength(1);
    expect(li.posts).toHaveLength(1);
  });

  it('AR-5.3 an approved post edited in the calendar after scheduling is refused at the claim', async () => {
    const s = setup();
    s.bGw.setSource('post_b');
    const approved = approvalHash(approvedContentOf({ content: 'Hello world', image: '[]', settings: '{}' }));
    s.store.add(newTarget({ id: 'b', postId: 'post_b', platform: 'bluesky', dueAt: DUE_AT, approvalStatus: 'approved', approvedContentHash: approved }));
    s.bGw.setSource('post_b', { content: 'Hello world (edited in the calendar)' });
    await s.h.tick();
    expect(s.store.targets.get('b')!.state).toBe('needs_attention');
    expect(s.bGw.postCalls).toHaveLength(0);
    expect(s.bsky.posts).toHaveLength(0);
  });
});
