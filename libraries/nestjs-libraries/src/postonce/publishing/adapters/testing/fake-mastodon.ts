/**
 * TEST DOUBLE. A stand-in Mastodon server behind `fetch`: media upload, media status, statuses and the public reads, in
 * the shapes of docs.joinmastodon.org (read 2027-01-02), and the storage the files are read from. Never imported by
 * production code.
 */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const MENTION = /@(\w+)@([\w.-]+\w)/g;

interface Status {
  id: string;
  url: string;
  content: string;
  created_at: string;
  media_attachments: { id: string }[];
  mentions: { acct: string }[];
}

export class FakeMastodon {
  token = 'ma-token-1';
  clock: () => Date = () => new Date();
  /** what arrived for each file: the whole form, as sent */
  readonly uploads: string[] = [];
  readonly statuses: Status[] = [];
  createCalls = 0;
  /** how often a file is still being worked on when asked */
  working = 0;
  /** the next create calls: `drop` makes the post and loses the answer, a number answers with that status and makes nothing */
  creates: ('drop' | number)[] = [];
  refusesUpload = 0;
  private readonly byKey = new Map<string, Status>();

  readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname === 'files.example') return new Response('the bytes', { headers: { 'content-length': '9' } });
    const headers = new Headers(init.headers);
    const path = url.pathname;
    // public reads, without a token
    if (/^\/api\/v1\/accounts\/\w+\/statuses$/.test(path)) return json(200, this.statuses);
    if (path.startsWith('/api/v1/statuses/')) {
      const found = this.statuses.find((s) => s.id === path.split('/').pop());
      return found ? json(200, found) : json(404, { error: 'Record not found' });
    }
    if (headers.get('authorization') !== `Bearer ${this.token}`) return json(401, { error: 'The access token is invalid' });
    if (/^\/api\/v[12]\/media$/.test(path)) {
      const chunks: Buffer[] = [];
      for await (const chunk of init.body as unknown as AsyncIterable<Buffer | string>) chunks.push(Buffer.from(chunk));
      if (this.refusesUpload) return json(this.refusesUpload, { error: 'Validation failed: File content type is invalid' });
      this.uploads.push(Buffer.concat(chunks).toString());
      return json(202, { id: `${this.uploads.length}`, url: null });
    }
    if (path.startsWith('/api/v1/media/')) return json(this.working-- > 0 ? 206 : 200, { id: path.split('/').pop() });
    if (path === '/api/v1/statuses') {
      this.createCalls++;
      const next = this.creates.shift();
      if (typeof next === 'number') return json(next, { error: 'Validation failed: Text is not right' });
      const key = headers.get('idempotency-key')!;
      const form = init.body as FormData;
      const id = `${100 + this.statuses.length}`;
      const made = this.byKey.get(key) ?? {
        id,
        url: `https://mastodon.social/@owner/${id}`,
        // a name at another server is a link that shows the name only
        content: `<p>${String(form.get('status')).replace(MENTION, '<span class="h-card"><a href="https://$2/@$1" class="u-url mention">@<span>$1</span></a></span>')}</p>`,
        mentions: [...String(form.get('status')).matchAll(MENTION)].map(([, name, server]) => ({ acct: `${name}@${server}` })),
        created_at: this.clock().toISOString(),
        media_attachments: form.getAll('media_ids[]').map((m) => ({ id: String(m) })),
      };
      if (!this.byKey.has(key)) this.statuses.unshift(made);
      this.byKey.set(key, made);
      if (next === 'drop') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      return json(200, made);
    }
    return json(404, { error: 'Not found' });
  };
}
