/**
 * TEST DOUBLE. A stand-in YouTube Data API behind `fetch`: resumable upload, channel, uploads playlist and video, in the
 * shapes Google's docs give (read 2026-12-30), and the storage the file is read from. Never imported by production code.
 */
export const CHANNEL_ID = 'UCtest000000000000000001';
const UPLOADS = 'UUtest000000000000000001';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const error = (status: number, reason: string, message = reason) => json(status, { error: { code: status, message, errors: [{ message, domain: 'youtube.quota', reason }] } });

interface Session {
  size: number;
  received: number;
  snippet: { title: string; description: string };
  status: Record<string, unknown>;
  videoId?: string;
}

export interface FakeVideo {
  id: string;
  snippet: { title: string; description: string };
  status: Record<string, unknown>;
  publishedAt: string;
}

export class FakeYouTube {
  token = 'google-token-1';
  clock: () => Date = () => new Date();
  size = 20 * 1024 * 1024;
  readonly sessions: Session[] = [];
  videos: FakeVideo[] = [];
  /** called for every piece that arrives */
  onPiece: () => void = () => undefined;
  refusesPieces = false;
  /** the last piece of the file: works; the video is made and the answer is lost; nothing arrives and Google answers 503, this many times */
  last: 'answer' | 'drop' = 'answer';
  troubles = 0;
  /** Google takes a piece without saying how much it has: the provider then hands the upload back and is asked to go on */
  silent = 0;
  /** the session no longer says what became of the upload */
  forgets = false;
  hidden = false;
  /** all bytes are there, and Google never says that the video exists */
  stalls = false;
  /** refuses to start an upload, with this reason */
  refuses: { status: number; reason: string } | null = null;
  uploadStatus: Record<string, unknown> = { uploadStatus: 'processed' };
  readonly started: URL[] = [];

  readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    if (url.hostname === 'files.example') {
      if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(this.size) } });
      return new Response('bytes', { status: 206 });
    }
    if (headers.get('authorization') !== `Bearer ${this.token}`) return error(401, 'authError', 'Invalid Credentials');

    if (url.pathname === '/upload/youtube/v3/videos' && init.method === 'POST') {
      if (this.refuses) return error(this.refuses.status, this.refuses.reason);
      this.started.push(url);
      this.sessions.push({ size: Number(headers.get('x-upload-content-length')), received: 0, ...JSON.parse(String(init.body)) });
      return new Response('', { status: 200, headers: { location: `https://www.googleapis.com/session/${this.sessions.length - 1}` } });
    }
    if (url.pathname.startsWith('/session/')) return this.upload(this.sessions[Number(url.pathname.split('/')[2])], headers.get('content-range')!);
    if (url.pathname === '/youtube/v3/channels') {
      return json(200, { items: [{ id: CHANNEL_ID, snippet: { title: 'Eco Champions' }, contentDetails: { relatedPlaylists: { uploads: UPLOADS } } }] });
    }
    if (url.pathname === '/youtube/v3/playlistItems') {
      const items = this.hidden ? [] : [...this.videos].reverse();
      return json(200, { items: items.map((v) => ({ snippet: { ...v.snippet, publishedAt: v.publishedAt }, contentDetails: { videoId: v.id, videoPublishedAt: v.publishedAt } })) });
    }
    if (url.pathname === '/youtube/v3/videos') {
      const found = this.videos.filter((v) => v.id === url.searchParams.get('id'));
      return json(200, { items: found.map((v) => ({ id: v.id, status: { ...v.status, ...this.uploadStatus } })) });
    }
    return error(404, 'notFound');
  };

  private upload(session: Session, range: string): Response {
    const done = () => json(200, { id: session.videoId });
    const [, end] = /bytes \d+-(\d+)\//.exec(range) ?? [];
    if (!end) {
      if (this.forgets) return error(503, 'backendError');
      if (session.videoId) return done();
      return new Response(null, { status: 308, ...(session.received ? { headers: { range: `bytes=0-${session.received - 1}` } } : {}) });
    }
    this.onPiece();
    if (this.refusesPieces) return error(400, 'badRequest');
    if (Number(end) + 1 < session.size) {
      session.received = Number(end) + 1;
      return new Response(null, { status: 308, ...(this.silent-- > 0 ? {} : { headers: { range: `bytes=0-${end}` } }) });
    }
    if (this.troubles-- > 0) return error(503, 'backendError');
    session.received = session.size;
    if (this.stalls) return error(503, 'backendError');
    session.videoId = `vid${this.videos.length + 1}`;
    this.videos.push({ id: session.videoId, snippet: session.snippet, status: session.status, publishedAt: this.clock().toISOString() });
    if (this.last === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    return done();
  }
}
