/**
 * TEST DOUBLE. A stand-in Bluesky behind `fetch`: login, picture upload, the video service, records and the public
 * reads, in the shapes of the AT Protocol lexicons (read 2027-01-02), and the storage the video is read from. Never
 * imported by production code.
 */
import { DID, blueskyUri, didDocument } from './fake-platforms';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const CID = 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku';
const blob = (mimeType: string, size: number) => ({ $type: 'blob', ref: { $link: CID }, mimeType, size });

interface PostRecord {
  text: string;
  createdAt: string;
  embed?: { $type: string; images?: { alt: string; aspectRatio?: { width: number; height: number } }[]; video?: unknown; alt?: string };
}

export class FakeBluesky {
  clock: () => Date = () => new Date();
  refusesLogin = false;
  /** no call gets an answer, the lookup's included */
  down = false;
  /** the next picture uploads answer with these statuses; 0 is a line that is down */
  refusesPicture: number[] = [];
  readonly pictures: number[] = [];
  videoUploads = 0;
  readonly posts: PostRecord[] = [];
  createCalls = 0;
  /** states a video goes through, the last one stays */
  video = ['JOB_STATE_ENCODING', 'JOB_STATE_COMPLETED'];
  /** the video service takes no video: its status and its words */
  refusesVideo: { status: number; error: string; message: string } | null = null;
  /** the next create calls: `drop` makes the post and loses the answer, `page` makes it and a server in between answers 408 with its own page, a number answers with that status and makes nothing */
  creates: ('drop' | 'page' | number)[] = [];

  readonly fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    if (this.down) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const url = new URL(input instanceof Request ? input.url : String(input));
    const call = url.pathname.split('/').pop()!;
    if (url.hostname === 'files.example') return new Response(init.method === 'HEAD' ? null : 'the video', { headers: { 'content-length': '9' } });
    if (url.hostname === 'plc.directory') return json(200, didDocument);
    const body = async () => Buffer.from(await (input instanceof Request ? input : new Response(init.body)).arrayBuffer());
    switch (call) {
      case 'com.atproto.server.createSession':
        if (this.refusesLogin) return json(401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' });
        return json(200, { did: DID, handle: 'owner.bsky.social', accessJwt: 'a', refreshJwt: 'r', active: true });
      case 'com.atproto.server.getServiceAuth':
        return json(200, { token: 'service' });
      case 'com.atproto.repo.uploadBlob': {
        const { length } = await body();
        const refused = this.refusesPicture.shift();
        if (refused === 0) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
        if (refused) return json(refused, { error: 'UpstreamFailure', message: 'Try later' });
        this.pictures.push(length);
        return json(200, { blob: blob('image/png', length) });
      }
      case 'app.bsky.video.uploadVideo':
        this.videoUploads++;
        if (this.refusesVideo) return json(this.refusesVideo.status, { error: this.refusesVideo.error, message: this.refusesVideo.message });
        return json(200, { jobId: 'job-1', did: DID, state: 'JOB_STATE_CREATED' });
      case 'app.bsky.video.getJobStatus': {
        const state = this.video.length > 1 ? this.video.shift()! : this.video[0];
        return json(200, { jobStatus: { jobId: 'job-1', did: DID, state, ...(state === 'JOB_STATE_COMPLETED' ? { blob: blob('video/mp4', 9) } : {}) } });
      }
      case 'com.atproto.repo.createRecord': {
        this.createCalls++;
        const next = this.creates.shift();
        if (typeof next === 'number') return json(next, { error: 'InvalidRequest', message: 'Record is not right' });
        this.posts.unshift({ ...JSON.parse((await body()).toString()).record, createdAt: this.clock().toISOString() });
        if (next === 'page') return new Response('<html>Request Timeout</html>', { status: 408, headers: { 'content-type': 'text/html' } });
        if (next === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
        return json(200, { uri: blueskyUri(`${this.posts.length}`), cid: CID });
      }
      case 'com.atproto.repo.listRecords':
        return json(200, { records: this.posts.map((value, i) => ({ uri: blueskyUri(`${this.posts.length - i}`), cid: CID, value })) });
      case 'app.bsky.feed.getPosts':
        return json(200, { posts: this.posts.map((_, i) => ({ uri: blueskyUri(`${i + 1}`) })) });
      default:
        return json(404, { error: 'NotFound', message: call });
    }
  };
}
