/**
 * TEST DOUBLES. A fake `fetch` answering with the documented response shapes of
 * each platform's read endpoints, and a fake upstream gateway that "posts" into
 * the same in-memory platforms. Never imported by production code.
 */
import twitterText from 'twitter-text';
import type { PublishRequest } from '../../adapter';
import type { AccountRef, Http, PublishSource, UpstreamGateway } from '../upstream.adapter';
import type { XReader } from '../x.checks';

export type Route = { status: number; body: unknown; headers?: Record<string, string> };

export class FakeHttp {
  readonly calls: string[] = [];
  private readonly routes: [string, () => Route][] = [];

  on(prefix: string, answer: Route | (() => Route)) {
    this.routes.unshift([prefix, typeof answer === 'function' ? answer : () => answer]);
    return this;
  }

  readonly fetch: Http = async (url, init) => {
    this.calls.push(`${init?.method ?? 'GET'} ${url}${init?.headers?.Authorization ? ' [auth]' : ''}`);
    const hit = this.routes.find(([p]) => url.startsWith(p));
    const r = hit ? hit[1]() : { status: 404, body: { error: 'NotFound' } };
    const headers = r.headers ?? {};
    return {
      status: r.status,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)),
    };
  };
}

export const DID = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz';
export const PDS = 'https://morel.us-east.host.bsky.network';

/** DID document as plc.directory returns it */
export const didDocument = {
  '@context': ['https://www.w3.org/ns/did/v1'],
  id: DID,
  alsoKnownAs: ['at://owner.bsky.social'],
  service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }],
};

export interface FakePost {
  id: string;
  text: string;
  createdAt: string;
}

/** A platform holding posts, so tests can count duplicates. */
export class FakePlatform {
  readonly posts: FakePost[] = [];
  private n = 0;
  create(text: string, at: Date) {
    const p = { id: `${++this.n}`, text, createdAt: at.toISOString() };
    this.posts.unshift(p);
    return p;
  }
}

export const blueskyUri = (rkey: string) => `at://${DID}/app.bsky.feed.post/3l${rkey.padStart(11, 'a')}`;

/** Bluesky read endpoints backed by a FakePlatform */
export function blueskyHttp(platform: FakePlatform) {
  return new FakeHttp()
    .on(`https://plc.directory/${encodeURIComponent(DID)}`, { status: 200, body: didDocument })
    .on(`${PDS}/xrpc/com.atproto.repo.listRecords`, () => ({
      status: 200,
      body: {
        records: platform.posts.map((p) => ({
          uri: blueskyUri(p.id),
          cid: `bafyrei${p.id}`,
          value: { $type: 'app.bsky.feed.post', text: p.text, createdAt: p.createdAt, langs: ['en'] },
        })),
      },
    }))
    .on('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts', () => ({
      status: 200,
      body: { posts: platform.posts.map((p) => ({ uri: blueskyUri(p.id), cid: `bafyrei${p.id}`, record: { text: p.text } })) },
    }));
}

export const account = (over: Partial<AccountRef> = {}): AccountRef => ({ internalId: DID, profile: 'owner.bsky.social', token: 'secret-token', ...over });

/** Upstream gateway double: `post` creates on the fake platform; `script` makes the next call misbehave. */
export class FakeGateway implements UpstreamGateway {
  readonly postCalls: { req: PublishRequest; message: string }[] = [];
  readonly sources = new Map<string, PublishSource>();
  next: ((req: PublishRequest, message: string) => Promise<{ postId: string; releaseURL: string }>) | null = null;
  clock: () => Date = () => new Date();

  constructor(
    private readonly platform: FakePlatform,
    private readonly ids: (p: FakePost) => { postId: string; releaseURL: string },
    readonly acct: AccountRef = account(),
    /** what the upstream provider makes of the message before the platform stores it */
    private readonly provider: (message: string) => string = (m) => m,
  ) {}

  setSource(postId: string, s: Partial<PublishSource> = {}) {
    this.sources.set(postId, { postId, content: 'Hello world', image: '[]', settings: '{}', deleted: false, since: new Date('2027-01-15T08:00:00Z'), ...s });
  }

  async source(req: PublishRequest) {
    const s = this.sources.get(req.postId);
    if (!s) throw new Error('no such post');
    return s;
  }

  async account() {
    return this.acct;
  }

  async renew() {
    return null;
  }

  async post(req: PublishRequest, _source: PublishSource, message: string) {
    this.postCalls.push({ req, message });
    if (this.next) {
      const f = this.next;
      this.next = null;
      return f(req, message);
    }
    return this.ids(this.platform.create(this.provider(message), this.clock()));
  }

  async postInSteps(req: PublishRequest, source: PublishSource, message: string, steps: Parameters<UpstreamGateway['postInSteps']>[3]) {
    await steps.sending();
    return this.post(req, source, message);
  }

  /** creates the post, then the worker dies before the answer arrives */
  createThenHang() {
    this.next = async (_req, message) => {
      this.platform.create(this.provider(message), this.clock());
      return new Promise(() => undefined);
    };
  }
}

const UNAUTHORIZED = { status: 401, body: { title: 'Unauthorized', type: 'about:blank', status: 401, detail: 'Unauthorized' } };

/** how the stand-in writes X's own link to the files of a post: the reader shows it the way X does, marked as media */
export const MEDIA_LINK = 'https://t.co/Media12345';

/** X reads backed by a FakePlatform, in the GET /2/users/:id/tweets and /2/tweets/:id shapes */
export class FakeXReader implements XReader {
  readonly calls: string[] = [];
  status = 200;
  nextToken?: string;
  /** the token X takes; without it any */
  token?: () => string;
  /** an address X takes for a link and our list of endings does not have */
  alsoLinks?: RegExp;
  /** X does not say where the links lead */
  withoutEntities = false;
  constructor(private readonly platform: FakePlatform) {}

  private refuses(a: AccountRef) {
    return !!this.token && a.token !== `oauth2:${this.token()}`;
  }

  /** X puts a t.co address in place of every link, also of a bare domain, and escapes &, < and > */
  private shown(full: string, id: string) {
    const links = twitterText.extractUrlsWithIndices(full);
    const wrapped = links.reduceRight((t, { indices: [from, to] }, i) => `${t.slice(0, from)}https://t.co/AbC123xyz${i}${t.slice(to)}`, full);
    const text = (this.alsoLinks ? wrapped.replace(this.alsoLinks, 'https://t.co/AbC123xyz') : wrapped).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // where each link leads; a bare domain is given with http
    const urls = links.map(({ url, indices: [start, end] }, i) => ({
      start,
      end,
      url: `https://t.co/AbC123xyz${i}`,
      ...(url === MEDIA_LINK ? { expanded_url: `https://x.com/owner/status/${id}/photo/1`, media_key: `3_${id}` } : { expanded_url: /^https?:/i.test(url) ? url : `http://${url}` }),
    }));
    return { text, ...(urls.length && !this.withoutEntities ? { entities: { urls } } : {}) };
  }

  async timeline(_a: AccountRef, startTime: Date, max: number) {
    this.calls.push(`timeline since ${startTime.toISOString()} max ${max}`);
    if (this.refuses(_a)) return UNAUTHORIZED;
    if (this.status !== 200) return { status: this.status, body: { title: 'Too Many Requests', detail: 'Too Many Requests', type: 'about:blank', status: this.status } };
    const data = this.platform.posts
      .filter((p) => Date.parse(p.createdAt) >= startTime.getTime())
      .map((p) => ({ id: p.id, ...this.shown(p.text, p.id), edit_history_tweet_ids: [p.id] }));
    return {
      status: 200,
      body: data.length
        ? { data, meta: { result_count: data.length, newest_id: data[0].id, oldest_id: data[data.length - 1].id, ...(this.nextToken ? { next_token: this.nextToken } : {}) } }
        : { meta: { result_count: 0 } },
    };
  }

  async tweet(_a: AccountRef, id: string) {
    this.calls.push(`tweet ${id}`);
    if (this.refuses(_a)) return UNAUTHORIZED;
    const p = this.platform.posts.find((x) => x.id === id);
    if (!p) return { status: 200, body: { errors: [{ value: id, detail: `Could not find tweet with id: [${id}].`, title: 'Not Found Error', resource_type: 'tweet', parameter: 'id', resource_id: id, type: 'https://api.twitter.com/2/problems/resource-not-found' }] } };
    return { status: 200, body: { data: { id: p.id, text: p.text, edit_history_tweet_ids: [p.id] } } };
  }
}
