/**
 * TEST DOUBLE. A stand-in Facebook Page and a stand-in Threads behind `fetch`, in the shapes Meta's docs give
 * (read 2026-12-30). Never imported by production code.
 */
export const PAGE_ID = '100000000000001';
export const THREADS_ID = '25000000000000001';

const json = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const error = (status: number, message: string, code: number, subcode?: number) =>
  json(status, { error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: 'Abc' } });

interface Call {
  method: string;
  path: string;
  params: Record<string, unknown>;
}

/** What the publishing call does: works; publishes and the answer is lost; publishes and answers an error, or nothing but a 502; refuses and publishes nothing. */
export type Publish = 'answer' | 'drop' | 'error_after' | 'silent_after' | 'refused' | 'blocked' | 'duplicate';

abstract class FakeMeta {
  token = 'page-token-1';
  clock: () => Date = () => new Date();
  publish: Publish = 'answer';
  /** what `error_after` says: Meta's message, code and subcode */
  after: [string, number, number?] = ['An unknown error occurred', 1];
  /** the token stops working with the publishing call */
  diesAfter = false;
  /** what was published is not in the lists yet */
  hidden = false;
  readonly calls: Call[] = [];
  protected n = 0;
  protected abstract readonly version: string;
  protected abstract answer(call: Call): Response | Promise<Response>;

  readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const body: Record<string, unknown> = typeof init.body === 'string' ? JSON.parse(init.body) : {};
    if (init.body instanceof FormData) init.body.forEach((value, key) => (body[key] = value));
    const { access_token, ...params }: Record<string, unknown> = { ...Object.fromEntries(url.searchParams), ...body };
    const token = access_token ?? new Headers(init.headers).get('authorization')?.replace('Bearer ', '');
    const call = { method: init.method ?? 'GET', path: url.pathname.replace(this.version, ''), params };
    this.calls.push(call);
    if (token !== this.token) return error(400, 'Error validating access token: Session has expired', 190, 463);
    return this.answer(call);
  };

  count(path: string) {
    return this.calls.filter((c) => c.method === 'POST' && c.path === path).length;
  }

  /** runs `make` as the publishing call does today */
  protected published(make: () => object): Response {
    if (this.publish === 'refused') return error(400, '(#100) Invalid parameter', 100);
    if (this.publish === 'blocked') return error(400, 'The action attempted has been deemed abusive or is otherwise disallowed', 368);
    if (this.publish === 'duplicate') return error(400, 'Duplicate status message', 506);
    const made = make();
    if (this.diesAfter) this.token = 'page-token-2';
    if (this.publish === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    if (this.publish === 'error_after') return error(500, ...this.after);
    if (this.publish === 'silent_after') return json(502, '');
    return json(200, made);
  }
}

export interface FakePagePost {
  id: string;
  message?: string;
  created_time: string;
  permalink_url: string;
  photos: string[];
  video?: string;
  full_picture?: string;
}

export class FakeFacebook extends FakeMeta {
  protected readonly version = '/v25.0';
  readonly posts: FakePagePost[] = [];
  readonly photos: { id: string; url: string; alt?: unknown }[] = [];
  /** this many photo uploads are answered by a gateway in front of Facebook */
  photoErrors = 0;
  videoStatus: 'processing' | 'ready' | 'error' = 'ready';

  protected answer({ method, path, params }: Call) {
    if (method === 'POST' && path === `/${PAGE_ID}/photos`) {
      if (this.photoErrors-- > 0) return json(502, '<html>Bad Gateway</html>');
      if (params.published !== false) throw new Error('a photo on its own would be a post');
      const photo = { id: `77${++this.n}`, url: String(params.url), alt: params.alt_text_custom };
      this.photos.push(photo);
      return json(200, { id: photo.id });
    }
    if (method === 'POST' && (path === `/${PAGE_ID}/feed` || path === `/${PAGE_ID}/videos`)) {
      return this.published(() => {
        const video = path.endsWith('videos') ? `88${++this.n}` : undefined;
        const id = `${PAGE_ID}_99${++this.n}`;
        const attached = (params.attached_media ?? []) as { media_fbid: string }[];
        const permalink_url = video ? `/reel/${video}/` : `https://www.facebook.com/${PAGE_ID}/posts/${this.n}`;
        this.posts.push({
          id,
          message: String(params.message ?? params.description ?? '') || undefined,
          created_time: this.clock().toISOString().replace('.000Z', '+0000'),
          permalink_url,
          photos: attached.map((a) => this.photos.find((p) => p.id === a.media_fbid)!.url),
          ...(video ? { video } : {}),
        });
        return { id: video ?? id, permalink_url };
      });
    }
    if (path === `/${PAGE_ID}/published_posts`) {
      // Reels are not listed there
      const listed = this.hidden ? [] : this.posts.filter((p) => !p.video).reverse();
      const limit = Number(params.limit ?? 25);
      return json(200, { data: listed.slice(0, limit), ...(listed.length > limit ? { paging: { next: 'https://graph.facebook.com/next?access_token=page-token-1' } } : {}) });
    }
    const id = path.slice(1);
    const video = this.posts.find((p) => p.video === id);
    if (video) return json(200, { id, permalink_url: video.permalink_url, status: { video_status: this.videoStatus, publishing_phase: { status: 'completed', publish_status: 'published' } } });
    const post = this.posts.find((p) => p.id === id);
    if (post) return json(200, { id, permalink_url: post.permalink_url, is_published: true });
    return error(400, `Unsupported get request. Object with ID '${id}' does not exist`, 100, 33);
  }
}

export interface FakeThread {
  id: string;
  text: string;
  topic_tag?: string;
  timestamp: string;
  permalink: string;
  container: Record<string, unknown>;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
}

export class FakeThreads extends FakeMeta {
  protected readonly version = '/v1.0';
  readonly containers: { id: string; params: Record<string, unknown>; status: 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' }[] = [];
  readonly threads: FakeThread[] = [];
  /** this many container creations are answered by a gateway */
  creationErrors = 0;
  /** Threads takes the topic tag out of the words it gives back */
  movesTag: false | 'gone' | 'word' = false;
  used = 3;

  protected answer({ method, path, params }: Call) {
    if (method === 'POST' && path === `/${THREADS_ID}/threads`) {
      if (this.creationErrors-- > 0) return json(502, '<html>Bad Gateway</html>');
      const container = { id: `66${++this.n}`, params, status: 'IN_PROGRESS' as const };
      this.containers.push(container);
      return json(200, { id: container.id });
    }
    if (method === 'POST' && path === `/${THREADS_ID}/threads_publish`) {
      const container = this.containers.find((c) => c.id === params.creation_id)!;
      const before = this.threads.find((t) => t.container === container.params);
      // publishing the same container again gives the post that is there
      if (before && this.publish === 'answer') return json(200, { id: before.id });
      return this.published(() => {
        container.status = 'PUBLISHED';
        if (before) return { id: before.id };
        const text = String(container.params.text ?? '');
        const tag = this.movesTag ? text.match(/#(\w+)/)?.[1] : undefined;
        const id = `55${++this.n}`;
        this.threads.push({
          id,
          text: tag ? text.replace(`#${tag}`, this.movesTag === 'word' ? tag : '') : text,
          ...(tag ? { topic_tag: tag } : {}),
          timestamp: this.clock().toISOString().replace('.000Z', '+0000'),
          permalink: `https://www.threads.com/@owner.handle/post/T${this.n}`,
          container: container.params,
        });
        return { id };
      });
    }
    if (path === `/${THREADS_ID}/threads_publishing_limit`) return json(200, { data: [{ quota_usage: this.used, config: { quota_total: 250, quota_duration: 86400 } }] });
    if (path === `/${THREADS_ID}/threads`) return json(200, { data: this.hidden ? [] : [...this.threads].reverse().slice(0, Number(params.limit ?? 25)) });
    if (path === `/${THREADS_ID}`) return json(200, { id: THREADS_ID, username: 'owner.handle' });
    const id = path.slice(1);
    const container = this.containers.find((c) => c.id === id);
    if (container) {
      if (container.status === 'IN_PROGRESS') container.status = 'FINISHED';
      if (!String(params.fields).includes('status')) return error(400, 'Unsupported get request', 100, 33);
      return this.hidden && container.status === 'PUBLISHED' ? error(403, 'Application request limit reached', 4) : json(200, { id, status: container.status });
    }
    const thread = this.threads.find((t) => t.id === id);
    if (thread) return json(200, { id, permalink: thread.permalink, timestamp: thread.timestamp });
    return error(400, `Unsupported get request. Object with ID '${id}' does not exist`, 100, 33);
  }
}
