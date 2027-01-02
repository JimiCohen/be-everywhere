/**
 * TEST DOUBLE. A stand-in X: `client` takes the place of the twitter-api-v2 client the provider uploads with, `fetch`
 * answers posts, media descriptions and the storage, in the shapes of docs.x.com (read 2026-12-30). Never imported by
 * production code.
 */
import { FakePlatform, MEDIA_LINK } from './fake-platforms';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const textOf = (body: unknown) => (typeof body === 'string' ? body : JSON.stringify(body));

export class FakeX {
  token = 'x-token-1';
  readonly platform = new FakePlatform();
  clock: () => Date = () => new Date();
  videoSize = 3 * 1024 * 1024;
  readonly uploads: { id: string; bytes: Buffer; media_type: string; media_category?: string }[] = [];
  readonly descriptions: Record<string, string> = {};
  readonly tweets: { text: string; media?: { media_ids: string[] } }[] = [];
  createCalls = 0;
  segments = 0;
  /** states a video goes through, the last one stays */
  video = ['in_progress', 'succeeded'];
  /** what the next posting calls do: the answer is lost, a status, or a status with this answer (`made`: the post was made all the same) */
  creates: ('drop' | number | { status: number; body: unknown; made?: boolean })[] = [];
  /** the upload is refused with this status, as twitter-api-v2 reports it */
  refusesUpload = 0;
  /** the line drops during the next upload */
  dropsUpload = false;
  refusesDescription = 0;

  readonly client = {
    v2: {
      uploadMedia: async (bytes: Buffer, how: { media_type: string; media_category?: string }) => {
        this.refuse();
        const id = `m${this.uploads.length + 1}`;
        this.uploads.push({ id, bytes, ...how });
        return id;
      },
      post: async (path: string, body?: { media_type: string; media_category: string }) => {
        this.refuse();
        if (path === 'media/upload/initialize') {
          this.uploads.push({ id: `m${this.uploads.length + 1}`, bytes: Buffer.alloc(0), ...body! });
          return { data: { id: `m${this.uploads.length}` } };
        }
        if (path.endsWith('/append')) this.segments++;
        return { data: { id: path.split('/')[2], processing_info: { state: 'pending' } } };
      },
      get: async () => ({ data: { processing_info: { state: this.video.length > 1 ? this.video.shift() : this.video[0] } } }),
    },
  };

  private refuse() {
    if (this.dropsUpload) {
      this.dropsUpload = false;
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    if (this.refusesUpload) throw Object.assign(new Error(`Request failed with code ${this.refusesUpload}`), { code: this.refusesUpload, data: { title: 'Forbidden', detail: 'You are not permitted to use this file.' } });
  }

  readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname === 'files.example') {
      if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(this.videoSize) } });
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range')!)!;
      return new Response(new Uint8Array(Number(to) - Number(from) + 1), { status: 206 });
    }
    if (new Headers(init.headers).get('authorization') !== `Bearer ${this.token}`) return json(401, { title: 'Unauthorized', status: 401, detail: 'Unauthorized' });
    const body = JSON.parse(String(init.body ?? '{}'));
    if (url.pathname === '/2/media/metadata') {
      if (this.refusesDescription) return json(this.refusesDescription, { title: 'Invalid Request', status: this.refusesDescription });
      this.descriptions[body.id] = body.metadata.alt_text.text;
      return json(200, { data: { id: body.id } });
    }
    if (url.pathname === '/2/tweets') {
      this.createCalls++;
      const next = this.creates.shift();
      if (typeof next === 'number') return json(next, { title: 'Service trouble', status: next });
      if (typeof next === 'object' && !next.made) return new Response(textOf(next.body), { status: next.status });
      this.tweets.push(body);
      // X ends the text of a post that has media with a link to that media
      const made = this.platform.create(`${body.text}${body.media ? ` ${MEDIA_LINK}` : ''}`, this.clock());
      if (next === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      if (typeof next === 'object') return new Response(textOf(next.body), { status: next.status });
      return json(201, { data: { id: made.id, text: body.text } });
    }
    return json(404, { title: 'Not Found' });
  };
}
