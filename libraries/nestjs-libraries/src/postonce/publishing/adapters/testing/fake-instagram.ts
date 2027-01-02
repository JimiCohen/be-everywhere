/**
 * TEST DOUBLE. A stand-in Instagram behind `fetch`: containers, their status, media_publish, the media list, the
 * collaborators edge and the publishing limit of the Instagram API with Facebook Login, in the shapes its docs give
 * (read 2026-12-30). Never imported by production code.
 */
export const GRAPH = 'https://graph.facebook.com/v25.0';
export const IG_ID = '17841400000000001';

export interface FakeContainer {
  id: string;
  params: Record<string, string>;
  status: 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' | 'ERROR';
}
export interface FakeMedia {
  id: string;
  caption: string;
  timestamp: string;
  permalink: string;
  collaborators: string[];
}

const json = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const error = (status: number, message: string, code: number, subcode?: number) =>
  json(status, { error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: 'Abc' } });

export class FakeInstagram {
  userToken = 'user-token-1';
  pageToken = 'page-token-1';
  clock: () => Date = () => new Date();
  readonly containers: FakeContainer[] = [];
  readonly media: FakeMedia[] = [];
  readonly calls: { method: string; path: string; params: Record<string, string> }[] = [];
  /** names Instagram cannot invite: misspelled, private, or closed to collaborator tags */
  refusedNames: string[] = [];
  /** what invited people did; nothing means they have not answered */
  readonly answers: Record<string, 'Accepted' | 'declined'> = {};
  /** how many status questions a container answers with IN_PROGRESS; Infinity never finishes */
  slowness = 0;
  /** media_publish: works; publishes and the answer is lost; the connection breaks before; publishes and answers an error; the worker dies after; refuses; publishes and names the daily limit to a second call */
  publish: 'answer' | 'drop' | 'break' | 'create_failed' | 'blocked' | 'hang' | 'refused' | 'limit_after' | 'error_after' = 'answer';
  /** what `error_after` says, with a 500: message, code and subcode */
  after: [string, number, number?] = ['An unknown error occurred', 1];
  /** container creation is answered by a gateway in front of Instagram */
  creationErrors = 0;
  /** this many container creations are refused because of too many calls */
  creationLimits = 0;
  /** the next creation of a carousel itself is answered by a gateway */
  carouselErrors = 0;
  /** both tokens stop working with the publishing call */
  diesAfter = false;
  /** what was published cannot be seen yet: not in the list, and its container does not say so */
  hidden = false;
  /** questions about a container get no answer */
  statusHangs = false;
  used = 3;
  private n = 0;

  publishCalls() {
    return this.calls.filter((c) => c.path === `/${IG_ID}/media_publish`).length;
  }
  parents() {
    return this.containers.filter((c) => !c.params.is_carousel_item);
  }

  readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const params = Object.fromEntries(url.searchParams);
    const path = url.pathname.replace('/v25.0', '');
    const token = params.access_token ?? new Headers(init.headers).get('authorization')?.replace('Bearer ', '');
    this.calls.push({ method, path, params });
    if (token !== this.pageToken && token !== this.userToken) return error(400, 'Error validating access token: Session has expired', 190, 463);
    if (method === 'POST' && path === `/${IG_ID}/media`) return this.create(params);
    if (method === 'POST' && path === `/${IG_ID}/media_publish`) return this.publishContainer(params.creation_id);
    if (path === `/${IG_ID}/media`) return json(200, { data: this.hidden ? [] : [...this.media].reverse().slice(0, Number(params.limit ?? 25)) });
    if (path === `/${IG_ID}/content_publishing_limit`) return json(200, { data: [{ config: { quota_total: 50, quota_duration: 86400 }, quota_usage: this.used }] });
    if (path === `/${IG_ID}`) return json(200, { username: 'owner.handle', id: IG_ID });
    const [, id, edge] = path.split('/');
    const media = this.media.find((m) => m.id === id);
    if (media && edge === 'collaborators') {
      const data = media.collaborators
        .filter((name) => this.answers[name] !== 'declined')
        .map((username, i) => ({ id: `9000${i}`, username, invite_status: this.answers[username] ?? 'Pending' }));
      return json(200, { data });
    }
    if (media) return json(200, { id, permalink: media.permalink, timestamp: media.timestamp });
    const container = this.containers.find((c) => c.id === id);
    if (container && params.fields?.includes('status_code')) {
      if (this.statusHangs) return new Promise<Response>(() => undefined);
      if (this.hidden && container.status === 'PUBLISHED') return error(403, 'Application request limit reached', 4);
      if (container.status === 'IN_PROGRESS' && this.slowness-- <= 0) container.status = 'FINISHED';
      return json(200, { status_code: container.status, status: container.status, id });
    }
    return error(400, `Unsupported get request. Object with ID '${id}' does not exist`, 100, 33);
  };

  private create(params: Record<string, string>) {
    if (this.creationErrors-- > 0) return json(502, '<html>Bad Gateway</html>');
    if (this.creationLimits-- > 0) return error(403, 'Application request limit reached', 4);
    if (params.media_type === 'CAROUSEL' && this.carouselErrors-- > 0) return json(502, '<html>Bad Gateway</html>');
    const names: string[] = JSON.parse(params.collaborators ?? '[]');
    if (names.some((name) => name.startsWith('@') || this.refusedNames.includes(name))) return error(400, 'Invalid user id', 100, 2207018);
    if (names.length && params.is_carousel_item) return error(400, 'param collaborators is not allowed', 100);
    const container: FakeContainer = { id: `1788${++this.n}`, params, status: 'IN_PROGRESS' };
    this.containers.push(container);
    return json(200, { id: container.id });
  }

  private publishContainer(id: string): Response | Promise<Response> {
    if (this.publish === 'break') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    if (this.publish === 'refused') return error(400, 'Action is blocked', 4, 2207051);
    const container = this.containers.find((c) => c.id === id);
    if (container?.status !== 'FINISHED') return error(400, 'Media ID is not available', 9007, 2207027);
    container.status = 'PUBLISHED';
    const n = this.media.length + 1;
    const media = {
      id: `1799${n}`,
      caption: container.params.caption ?? '',
      timestamp: this.clock().toISOString().replace('.000Z', '+0000'),
      permalink: `https://www.instagram.com/p/POST${n}/`,
      collaborators: JSON.parse(container.params.collaborators ?? '[]') as string[],
    };
    this.media.push(media);
    if (this.diesAfter) [this.pageToken, this.userToken] = ['page-token-2', 'user-token-2'];
    if (this.publish === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    if (this.publish === 'create_failed') return error(400, 'Please try creating the container again', -1, 2207032);
    if (this.publish === 'blocked') return error(400, 'Action is blocked', 4, 2207051);
    if (this.publish === 'limit_after') return error(400, 'You reached maximum number of posts', -1, 2207042);
    if (this.publish === 'error_after') return error(500, ...this.after);
    if (this.publish === 'hang') return new Promise<Response>(() => undefined);
    return json(200, { id: media.id });
  }
}
