/**
 * TEST DOUBLE. A stand-in TikTok behind `fetch`: the token, creator info, init, upload and status calls of the
 * Content Posting API in the shapes its docs give (read 2026-12-25), plus the file store the video is read from.
 * Never imported by production code.
 */
export const API = 'https://open.tiktokapis.com/v2';
export const VIDEO_URL = 'https://files.example/uploads/2027/01/15/tiktok-version.mp4';

export interface FakeVideo {
  publishId: string;
  info: Record<string, unknown>;
  size: number;
  received: number;
  status: 'PROCESSING_UPLOAD' | 'PUBLISH_COMPLETE' | 'FAILED';
  failReason?: string;
  /** given only after moderation, and only to a public post */
  postId?: string;
}

const json = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const ok = { code: 'ok', message: '', log_id: '20270115090000ABCDEF' };

export class FakeTikTok {
  token = 'tt-token-1';
  readonly file = new Uint8Array(2048).fill(7);
  readonly videos: FakeVideo[] = [];
  readonly calls: { method: string; url: string; body: string }[] = [];
  /** a private account, as TikTok asks of everyone who posts through an app it has not audited */
  creator = {
    creator_avatar_url: 'https://p16.example/avatar.jpg',
    creator_username: 'owner.handle',
    creator_nickname: 'Owner Nick',
    privacy_level_options: ['FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
    comment_disabled: false,
    duet_disabled: false,
    stitch_disabled: false,
    max_video_post_duration_sec: 300,
  };
  /** the next answers, once each: an error code with the HTTP status it comes with */
  readonly refuse: { path: string; status: number; code: string }[] = [];
  /** what TikTok makes of a video it received whole */
  verdict: { status: FakeVideo['status']; failReason?: string } = { status: 'PUBLISH_COMPLETE' };
  moderated = true;
  /** the last byte arrives, then: the answer is lost, a gateway error comes back, or the worker dies */
  afterUpload: 'answer' | 'drop' | 'gateway_error' | 'hang' = 'answer';
  /** what the next tries get when the same bytes come a second time (send-video-file: 416, the range was already received) */
  againStatus = 0;
  /** bytes TikTok never gets, because the connection breaks before the end */
  breaksOff = false;

  /** this many calls are answered by a gateway in front of TikTok */
  gatewayErrors = 0;

  private n = 0;

  inits() {
    return this.calls.filter((c) => c.url === `${API}/post/publish/video/init/`).length;
  }

  readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const method = init.method ?? 'GET';
    if (url === VIDEO_URL) return this.serveFile(method, new Headers(init.headers));
    if (method === 'PUT') return this.upload(url, init);
    const body = init.body ? String(init.body) : '';
    this.calls.push({ method, url, body });
    if (this.gatewayErrors-- > 0) return json(502, '<html>Bad Gateway</html>');
    const planned = this.refuse.findIndex((r) => url.startsWith(`${API}${r.path}`));
    if (planned >= 0) {
      const [r] = this.refuse.splice(planned, 1);
      return json(r.status, { data: {}, error: { code: r.code, message: `about ${r.code}`, log_id: 'x' } });
    }
    if (new Headers(init.headers).get('authorization') !== `Bearer ${this.token}`) {
      return json(401, { data: {}, error: { code: 'access_token_invalid', message: 'The access token is invalid.', log_id: 'x' } });
    }
    if (url === `${API}/post/publish/creator_info/query/`) return json(200, { data: this.creator, error: ok });
    if (url === `${API}/post/publish/video/init/`) return this.init(JSON.parse(body));
    if (url === `${API}/post/publish/status/fetch/`) return this.status(JSON.parse(body).publish_id);
    return json(404, { error: { code: 'not_found', message: '', log_id: 'x' } });
  };

  private serveFile(method: string, headers: Headers) {
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(this.file.length) } });
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(headers.get('range') ?? '') ?? [];
    return new Response(this.file.slice(Number(from), Number(to) + 1), { status: 206 });
  }

  private init(request: { post_info: Record<string, unknown>; source_info: { video_size: number } }) {
    const publishId = `v_pub_file~v2-1.${7000 + ++this.n}`;
    this.videos.push({ publishId, info: request.post_info, size: request.source_info.video_size, received: 0, status: 'PROCESSING_UPLOAD' });
    return json(200, { data: { publish_id: publishId, upload_url: `https://open-upload.example/video/?upload_id=${publishId}` }, error: ok });
  }

  private async upload(url: string, init: RequestInit) {
    const video = this.videos.find((v) => url.endsWith(v.publishId))!;
    if (this.breaksOff) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    if (this.againStatus && video.received >= video.size) return json(this.againStatus, { error: { code: 'invalid_range', message: '', log_id: 'x' } });
    video.received += (await new Response(init.body).arrayBuffer()).byteLength;
    if (video.received >= video.size) {
      video.status = this.verdict.status;
      video.failReason = this.verdict.failReason;
      if (this.moderated) this.moderate();
    }
    if (this.afterUpload === 'hang') return new Promise<Response>(() => undefined);
    if (this.afterUpload === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    if (this.afterUpload === 'gateway_error') return json(502, 'Bad Gateway');
    return new Response(null, { status: 201 });
  }

  /** moderation is done: posts everyone may see get their public ID */
  moderate() {
    for (const [i, v] of this.videos.entries()) {
      if (v.status === 'PUBLISH_COMPLETE' && v.info.privacy_level === 'PUBLIC_TO_EVERYONE') v.postId = `751234567890123456${i}`;
    }
  }

  private status(publishId: string) {
    const v = this.videos.find((x) => x.publishId === publishId);
    if (!v) return json(400, { data: {}, error: { code: 'invalid_publish_id', message: '', log_id: 'x' } });
    // an int64 written as a number, as TikTok sends it: JSON.parse would round it
    return json(
      200,
      `{"data":{"status":"${v.status}"${v.failReason ? `,"fail_reason":"${v.failReason}"` : ''}${v.postId ? `,"publicaly_available_post_id":[${v.postId}]` : ''}},"error":${JSON.stringify(ok)}}`,
    );
  }
}
