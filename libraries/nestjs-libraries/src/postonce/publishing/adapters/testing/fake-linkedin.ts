/**
 * TEST DOUBLE. A stand-in LinkedIn behind `fetch`: image and video upload, video status and posts, in the shapes of
 * LinkedIn's docs (read 2026-12-30), and the storage the video is read from. Never imported by production code.
 */
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const PART = 4 * 1024 * 1024;

export interface LinkedInPost {
  commentary: string;
  content?: { media?: { id: string; altText?: string }; multiImage?: { images: { id: string; altText?: string }[] } };
}

export class FakeLinkedIn {
  token = 'li-token-1';
  videoSize = 9 * 1024 * 1024;
  readonly posts: LinkedInPost[] = [];
  createCalls = 0;
  /** parts of the video as they arrived: which address got how many bytes */
  readonly parts: { part: number; bytes: number }[] = [];
  readonly images: string[] = [];
  finalized: { uploadToken: string; uploadedPartIds: string[] } | null = null;
  /** statuses the video goes through, the last one stays */
  video = ['PROCESSING', 'AVAILABLE'];
  /** the next create calls: `drop` makes the post and loses the answer, a number answers with that status and makes nothing, other words are a 400 that is not LinkedIn's own JSON */
  creates: (number | string | { http: number; body: unknown })[] = [];

  readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const size = () => (init.body as Buffer).length;
    if (url.hostname === 'files.example') {
      if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(this.videoSize) } });
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range')!)!;
      return new Response(new Uint8Array(Number(to) - Number(from) + 1), { status: 206 });
    }
    if (new Headers(init.headers).get('authorization') !== `Bearer ${this.token}`) return json(401, { status: 401, code: 'EXPIRED_ACCESS_TOKEN', message: 'The token used in the request has expired' });
    const action = url.searchParams.get('action');
    if (url.pathname === '/rest/images' && action === 'initializeUpload') {
      const id = `urn:li:image:${this.images.length + 1}`;
      this.images.push(id);
      return json(200, { value: { uploadUrl: `https://www.linkedin.com/dms-uploads/${id}`, image: id } });
    }
    if (url.pathname === '/rest/videos' && action === 'initializeUpload') {
      const parts = Math.ceil(this.videoSize / PART);
      const uploadInstructions = Array.from({ length: parts }, (_, i) => ({ uploadUrl: `https://www.linkedin.com/dms-uploads/part/${i}`, firstByte: i * PART, lastByte: Math.min((i + 1) * PART, this.videoSize) - 1 }));
      return json(200, { value: { video: 'urn:li:video:1', uploadToken: 'upload-token', uploadInstructions } });
    }
    if (url.pathname === '/rest/videos' && action === 'finalizeUpload') {
      this.finalized = JSON.parse(String(init.body)).finalizeUploadRequest;
      return json(200, {});
    }
    if (url.pathname.startsWith('/dms-uploads/part/')) {
      const part = Number(url.pathname.split('/').pop());
      this.parts.push({ part, bytes: size() });
      return new Response(null, { status: 200, headers: { etag: `etag-${part}` } });
    }
    if (url.pathname.startsWith('/dms-uploads/')) return new Response(null, { status: 201 });
    if (url.pathname.startsWith('/rest/videos/')) return json(200, { status: this.video.length > 1 ? this.video.shift() : this.video[0] });
    if (url.pathname === '/rest/posts' && init.method === 'POST') {
      this.createCalls++;
      const next = this.creates.shift();
      if (typeof next === 'number') return json(next, { status: next, message: next === 422 ? 'Content is a duplicate' : 'Internal error' });
      if (next && typeof next === 'object') return json(next.http, next.body);
      if (next && next !== 'drop') return new Response(next, { status: 400 });
      this.posts.push(JSON.parse(String(init.body)));
      if (next === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      return new Response('', { status: 201, headers: { 'x-restli-id': `urn:li:share:${this.posts.length}` } });
    }
    return json(404, { status: 404, message: 'Not found' });
  };
}
