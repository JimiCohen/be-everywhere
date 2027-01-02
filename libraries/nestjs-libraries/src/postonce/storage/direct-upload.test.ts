import { S3Client } from '@aws-sdk/client-s3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_LIMITS } from '../account/workspace-limits';
import { WorkspaceLimitsService } from '../account/workspace-limits.service';
import { directName, directSize, partLength } from './direct-upload';

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = (file: string) => import(/* @vite-ignore */ file);
const MB = 1024 * 1024;
const OWNER = 'org_owner';
/** The one workspace with a quota: a reviewer's, made today. */
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const GUEST = `review-${day(Date.now()).replaceAll('-', '')}-6f0e2d1c-1111-4222-8333-944445555666`;
const MP4 = Buffer.concat([Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'), Buffer.alloc(200, 7)]);

/** TEST DOUBLE. The bucket behind the S3 client: open uploads and finished files. What is sent to a part's address is put in `arrives`. */
const fakeBucket = () => {
  const open = new Map<string, { key: string; startedAt: Date }>();
  const files = new Map<string, number>();
  const dates = new Map<string, Date>();
  const state = { open, files, dates, cannotRead: false, answerLost: false, repeats: false, stuck: '', arrives: 0, body: MP4, next: 0 };
  vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (command: { constructor: { name: string }; input: any }) => {
    const { Key: key, UploadId: id } = command.input;
    switch (command.constructor.name) {
      case 'CreateMultipartUploadCommand':
        open.set(`u${++state.next}`, { key, startedAt: new Date() });
        return { Key: key, UploadId: `u${state.next}` };
      case 'ListMultipartUploadsCommand': {
        const all = [...open].map(([UploadId, u]) => ({ UploadId, Key: u.key, Initiated: u.startedAt }));
        const from = command.input.KeyMarker ? Number(command.input.UploadIdMarker) : 0;
        // one at a time, to see that every page is read
        return { Uploads: all.slice(from, from + 1), IsTruncated: from + 1 < all.length, NextKeyMarker: 'next', NextUploadIdMarker: String(from + 1) };
      }
      case 'CompleteMultipartUploadCommand':
        if (state.repeats && files.has(key)) return {};
        if (open.get(id)?.key !== key) throw Object.assign(new Error('NoSuchUpload'), { name: 'NoSuchUpload' });
        open.delete(id);
        files.set(key, state.arrives);
        if (state.answerLost) throw new Error('socket hang up');
        return {};
      case 'GetObjectCommand':
        if (state.cannotRead) throw new Error('storage away');
        if (!files.has(key)) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
        return { ContentRange: `bytes 0-${state.body.length - 1}/${files.get(key)}`, Body: [state.body] };
      case 'DeleteObjectCommand':
        return void files.delete(key);
      case 'AbortMultipartUploadCommand':
        if (id === state.stuck || !open.delete(id)) throw new Error('NoSuchUpload');
        return {};
      case 'ListObjectsV2Command': {
        const all = [...dates].map(([Key, LastModified]) => ({ Key, LastModified }));
        const from = Number(command.input.ContinuationToken ?? 0);
        return { Contents: all.slice(from, from + 1), IsTruncated: from + 1 < all.length, NextContinuationToken: String(from + 1) };
      }
      case 'ListPartsCommand':
        return { Parts: [] };
    }
    throw new Error(command.constructor.name);
  }) as never);
  return state;
};

const settings = () => {
  for (const [name, value] of Object.entries({
    JWT_SECRET: 'a-test-secret', STORAGE_PROVIDER: 'cloudflare', STORAGE_ENDPOINT: 'https://storage.example.test', AWS_ACCESS_KEY_ID: 'key', AWS_SECRET_ACCESS_KEY: 'made-up', BUCKET_NAME: 'media',
    CLOUDFLARE_BUCKET_URL: 'https://media.example.test', POSTONCE_OWNER_WORKSPACE_ID: OWNER, POSTONCE_REVIEW_WORKSPACE: `${GUEST};instagram;${day(Date.now() + 5 * 86_400_000)}`,
  })) vi.stubEnv(name, value);
};

/** The real route with the real uploader and limits, over the bucket above and a database that holds these counts. */
const setup = async (has: { files?: number; bytes?: number } = {}) => {
  const bucket = fakeBucket();
  const { MediaController } = await load('@gitroom/backend/api/routes/media.controller');
  const { DirectUploadService } = await load('./direct-upload.service');
  const rows: { path: string; size: number }[] = [];
  const limits = new WorkspaceLimitsService({ files: async () => (has.files ?? 0) + rows.length, stored: async () => ({ bytes: (has.bytes ?? 0) + rows.reduce((a, r) => a + r.size, 0), versions: 0 }) } as never);
  const saving = { fails: false };
  const media = { saveUploadedFile: async (_org: string, _name: string, path: string, _original: string, size: number) => { if (saving.fails) throw new Error('database away'); rows.push({ path, size }); return { id: 'm', path }; } };
  const removed: string[] = [];
  const { StoredFilesService } = await load('./stored-files.service');
  const stored = new StoredFilesService({ named: async (_where: unknown, among: string[]) => rows.map((r) => r.path).filter((path) => among.includes(path)) });
  const direct = new DirectUploadService(limits, stored);
  const controller = new MediaController(media, {}, direct, { removeUnused: async (paths: string[]) => void removed.push(...paths) });
  const ask = async (org: string, endpoint: string, body: object) => {
    const res = { code: 0, body: undefined as any, headersSent: false, statusCode: 200, status: (code: number) => ((res.code = res.statusCode = code), res), json: (json: unknown) => ((res.headersSent = true), (res.body = json), res), end: () => res };
    try {
      await controller.uploadFile({ id: org }, { body, org: { id: org } }, res, endpoint);
    } catch (err) {
      const e = err as { status?: number; message: string };
      return { code: e.status ?? 500, body: { message: e.message } as any };
    }
    return { code: res.code, body: res.body };
  };
  const begin = (org: string, size: number) => ask(org, 'create-multipart-upload', { file: { name: 'clip.mp4' }, size });
  return { bucket, ask, begin, rows, direct, saving, removed, limits };
};

describe('D-230 the name of a file sent straight to the bucket', () => {
  beforeEach(settings);
  afterEach(() => vi.unstubAllEnvs());

  it('D-230 says how long the file is, to the workspace that began it only, and never twice the same', () => {
    const key = `${directName(OWNER, 7 * MB)}.mp4`;
    expect(directSize(OWNER, key)).toBe(7 * MB);
    expect(directSize(GUEST, key)).toBeNull();
    expect(directName(OWNER, 1)).not.toBe(directName(OWNER, 1));
    for (const bad of [key.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')), key.replace(/-[0-9a-z]+-/, '-zzzzz-'), 'a.mp4', '', undefined, { key }, `x/${key}`]) expect(directSize(OWNER, bad)).toBeNull();
  });

  it('D-230 without a secret nothing is signed and nothing passes', () => {
    vi.stubEnv('JWT_SECRET', '');
    expect(() => directName(OWNER, 1)).toThrow(/JWT_SECRET/);
  });

  it('D-230 the parts are the ones the browser cuts, and together exactly the file', async () => {
    const cut = await load('@uppy/aws-s3/lib/MultipartUploader.js');
    for (const size of [1, 5 * MB, 5 * MB + 1, 12 * MB, 1000 * MB, 60_000 * MB + 3]) {
      const lengths: number[] = [];
      for (let n = 1, length; (length = partLength(size, n)); n++) lengths.push(length);
      expect(lengths.reduce((a, b) => a + b, 0)).toBe(size);
      // the library itself, asked for its parts of a file this long
      const seen: number[] = [];
      const uploader = new cut.default({ size, slice: (from: number, to: number) => ({ size: to - from }) }, {
        file: {}, shouldUseMultipart: true, companionComm: { uploadFile: async (_file: unknown, chunks: { getData: () => { size: number } }[]) => void seen.push(...chunks.map((c) => c.getData().size)) },
      });
      uploader.start();
      await new Promise((done) => setTimeout(done, 0));
      expect(seen).toEqual(lengths);
    }
    for (const part of [0, -1, 1.5, NaN, 4]) expect(partLength(12 * MB, part)).toBeNull();
  });
});

describe('D-230 files sent straight to the bucket', () => {
  beforeEach(() => {
    vi.resetModules();
    settings();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('D-230 every step is for a file of this workspace: another one cannot sign, list, finish or stop it', async () => {
    const { ask, begin, bucket } = await setup();
    const { body: made } = await begin(OWNER, 300);
    const steps: [string, object][] = [
      ['sign-part', { ...made, partNumber: '1' }],
      ['list-parts', made],
      ['complete-multipart-upload', { ...made, parts: [] }],
      ['abort-multipart-upload', made],
      ['prepare-upload-parts', { partData: { ...made, parts: [{ number: 1 }] } }],
      // a second key beside it does not help
      ['prepare-upload-parts', { key: `${directName(GUEST, 300)}.mp4`, partData: { ...made, parts: [{ number: 1 }] } }],
    ];
    for (const [endpoint, body] of steps) expect(await ask(GUEST, endpoint, body), endpoint).toEqual({ code: 403, body: { message: 'This upload was not started in this workspace.' } });
    // nor does a file of one's own beside it
    const { body: own } = await begin(GUEST, 300);
    for (const [endpoint, body] of steps.slice(0, 4)) expect((await ask(GUEST, endpoint, { ...body, partData: own })).code, endpoint).toBe(403);
    expect([bucket.open.size, bucket.files.size]).toEqual([2, 0]);
    for (const [endpoint, body] of steps.slice(0, 2)) expect((await ask(OWNER, endpoint, body)).code, endpoint).toBe(200);
  }, 120000);

  it('D-230 the address of a part is signed for its exact length', async () => {
    const { ask, begin } = await setup();
    const { body: made } = await begin(OWNER, 12 * MB);
    for (const endpoint of ['sign-part', 'prepare-upload-parts']) {
      const { body } = await ask(OWNER, endpoint, { ...made, partNumber: '3', partData: endpoint === 'sign-part' ? undefined : { ...made, parts: [{ number: 3 }] } });
      const url = new URL(body.url ?? body.presignedUrls[3]);
      expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain('content-length');
    }
    expect(await ask(OWNER, 'sign-part', { ...made, partNumber: '4' })).toMatchObject({ code: 400 });
  }, 120000);

  it('D-230 a file whose length is not the announced one is removed, and a right one is saved with its length', async () => {
    const { ask, begin, bucket, rows } = await setup();
    const { body: made } = await begin(OWNER, 300);
    bucket.arrives = 301;
    expect(await ask(OWNER, 'complete-multipart-upload', { ...made, parts: [] })).toEqual({ code: 400, body: { message: 'The file did not arrive whole. Please try again.' } });
    expect([bucket.files.size, rows.length]).toEqual([0, 0]);
    const { body: again } = await begin(OWNER, 300);
    bucket.arrives = 300;
    expect(await ask(OWNER, 'complete-multipart-upload', { ...again, parts: [] })).toMatchObject({ code: 200, body: { saved: { id: 'm' } } });
    expect(rows).toEqual([{ path: `https://media.example.test/${again.key}`, size: 300 }]);
  }, 120000);

  it('D-230 a file that cannot be written down is not kept, and no length or an old page begins nothing', async () => {
    const { ask, begin, bucket, saving, removed } = await setup();
    for (const size of [0, -1, 1.5, NaN, undefined]) expect((await begin(OWNER, size as number)).code).toBe(400);
    expect(bucket.open.size).toBe(0);
    const { body: made } = await begin(OWNER, 300);
    bucket.arrives = 300;
    saving.fails = true;
    expect((await ask(OWNER, 'complete-multipart-upload', { ...made, parts: [] })).code).toBe(500);
    expect(removed).toEqual([`https://media.example.test/${made.key}`]);
  }, 120000);

  it('D-230 a workspace with a quota: too big is refused at the start, and uploads that are open take room', async () => {
    const { begin, bucket } = await setup({ bytes: 100 * MB });
    expect(await begin(GUEST, REVIEW_LIMITS.fileSize! + 1)).toEqual({ code: 400, body: { message: 'Files here can be up to 50 MB. Nothing was stored.' } });
    // somebody else's open uploads do not count
    await begin(OWNER, 900 * MB);
    const sent = [await begin(GUEST, 50 * MB), await begin(GUEST, 49 * MB), await begin(GUEST, 2 * MB)];
    expect(sent.map((s) => s.code)).toEqual([200, 200, 403]);
    expect(bucket.open.size).toBe(3);
  }, 120000);

  it('D-230 small files count with their own length, so many can be chosen at once', async () => {
    const { begin } = await setup({ bytes: 150 * MB });
    expect((await Promise.all([1, 2, 3, 4, 5].map(() => begin(GUEST, MB)))).map((s) => s.code)).toEqual(Array(5).fill(200));
  }, 120000);

  it('D-232 a file that arrived while the last step failed is not left behind', async () => {
    const { ask, begin, bucket, rows } = await setup();
    const { body: made } = await begin(OWNER, 300);
    Object.assign(bucket, { arrives: 300, cannotRead: true });
    expect((await ask(OWNER, 'complete-multipart-upload', { ...made, parts: [] })).code).toBe(500);
    expect([bucket.files.size, rows.length]).toEqual([0, 0]);
  }, 120000);

  it('D-232 joining a long video may take ten minutes, and when the answer is lost a whole file is kept', async () => {
    const { ask, begin, bucket, rows } = await setup();
    const limits = vi.spyOn(AbortSignal, 'timeout');
    const { body: made } = await begin(OWNER, 1000 * MB);
    Object.assign(bucket, { arrives: 1000 * MB, answerLost: true });
    limits.mockClear();
    expect((await ask(OWNER, 'complete-multipart-upload', { ...made, parts: [] })).code).toBe(200);
    expect(limits.mock.calls).toEqual([[600_000], [60_000]]);
    expect(rows).toEqual([{ path: `https://media.example.test/${made.key}`, size: 1000 * MB }]);
    // one that did not arrive whole is not
    const { body: other } = await begin(OWNER, 300);
    bucket.arrives = 299;
    expect((await ask(OWNER, 'complete-multipart-upload', { ...other, parts: [] })).code).toBe(400);
    expect([bucket.files.size, rows.length]).toEqual([1, 1]);
    // nor one that is not there at all
    expect((await ask(OWNER, 'complete-multipart-upload', { ...other, parts: [] })).code).toBe(500);
  }, 120000);

  it('D-232 the last step sent again saves nothing twice and cannot remove the file that was saved', async () => {
    const { ask, begin, bucket, rows } = await setup();
    const { body: made } = await begin(OWNER, 300);
    bucket.arrives = 300;
    const last = () => ask(OWNER, 'complete-multipart-upload', { ...made, parts: [] });
    // at the same moment, and once more on a bucket that says yes again and then cannot be read
    expect((await Promise.all([last(), last()])).map((s) => s.code)).toEqual([200, 409]);
    bucket.repeats = true;
    expect((await last()).code).toBe(409);
    bucket.cannotRead = true;
    expect((await last()).code).toBe(409);
    expect([bucket.files.size, rows.length]).toEqual([1, 1]);
  }, 120000);

  it('D-232 a file that fits at the end is kept, whatever else is only open', async () => {
    const has = { bytes: 100 * MB };
    const { ask, begin, bucket } = await setup(has);
    const made = [await begin(GUEST, 50 * MB), await begin(GUEST, 50 * MB)];
    has.bytes = 110 * MB;
    bucket.arrives = 50 * MB;
    const sent = [];
    for (const { body } of made) sent.push((await ask(GUEST, 'complete-multipart-upload', { ...body, parts: [] })).code);
    expect(sent).toEqual([200, 403]);
  }, 120000);

  it('D-232 a bucket that never answers does not hold the next upload for ever', async () => {
    const { ask, begin, bucket } = await setup();
    const { body: made } = await begin(GUEST, 300);
    bucket.arrives = 300;
    const answers = vi.mocked(S3Client.prototype.send).getMockImplementation()!;
    const limit = new AbortController();
    const asked = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    vi.mocked(S3Client.prototype.send).mockImplementation(((command: { constructor: { name: string } }, options?: { abortSignal?: AbortSignal }) =>
      command.constructor.name === 'GetObjectCommand' ? new Promise((_, no) => options?.abortSignal?.addEventListener('abort', () => no(new Error('aborted')))) : (answers as any)(command)) as never);
    const stuck = ask(GUEST, 'complete-multipart-upload', { ...made, parts: [] });
    const next = begin(GUEST, 300);
    await new Promise((done) => setTimeout(done, 20));
    limit.abort();
    expect([(await stuck).code, (await next).code]).toEqual([500, 200]);
    expect(asked).toHaveBeenCalledWith(60_000);
  }, 120000);

  it('D-232 files that finish at the same moment are counted once', async () => {
    for (const [has, size, many] of [[{ bytes: 100 * MB }, 50 * MB, 2], [{ files: 16 }, 300, 4]] as const) {
      const { ask, begin, bucket, rows } = await setup(has);
      bucket.arrives = size;
      const made = await Promise.all(Array.from({ length: many }, () => begin(GUEST, size)));
      expect(made.map((m) => m.code)).toEqual(Array(many).fill(200));
      const sent = await Promise.all(made.map((m) => ask(GUEST, 'complete-multipart-upload', { ...m.body, parts: [] })));
      expect(sent.map((s) => s.code)).toEqual(Array(many).fill(200));
      expect(rows).toHaveLength(many);
      vi.restoreAllMocks();
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
    }
  }, 120000);

  it('D-230 uploads begun at the same moment cannot pass the quota together', async () => {
    const { begin } = await setup({ files: 19 });
    const sent = await Promise.all([1, 2, 3].map(() => begin(GUEST, 300)));
    expect(sent.map((s) => s.code).sort()).toEqual([200, 403, 403]);
  }, 120000);

  it('D-230 a quota that filled up meanwhile refuses the finished file too, and its parts go at once', async () => {
    const has = { files: 19 };
    const { ask, begin, bucket, rows } = await setup(has);
    const { body: made } = await begin(GUEST, 300);
    has.files = 20;
    bucket.arrives = 300;
    expect((await ask(GUEST, 'complete-multipart-upload', { ...made, parts: [] })).code).toBe(403);
    expect([bucket.open.size, bucket.files.size, rows.length]).toEqual([0, 0, 0]);
  }, 120000);

  it('D-230 what nobody finished is removed after a day, and nothing younger', async () => {
    const { begin, bucket, direct } = await setup();
    for (let i = 0; i < 3; i++) await begin(OWNER, 300);
    const [first, second] = [...bucket.open.values()];
    first.startedAt = new Date(Date.now() - 25 * 3600_000);
    second.startedAt = new Date(Date.now() - 23 * 3600_000);
    expect(await direct.giveUpOld()).toBe(1);
    expect(bucket.open.size).toBe(2);
    // one that cannot be removed does not keep the next
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bucket.stuck = [...bucket.open.keys()][0];
    for (const upload of bucket.open.values()) upload.startedAt = first.startedAt;
    expect(await direct.giveUpOld()).toBe(1);
    expect([...bucket.open.keys()]).toEqual([bucket.stuck]);
    // on the disk there is no bucket to ask
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.mocked(S3Client.prototype.send).mockClear();
    expect(await direct.giveUpOld()).toBe(0);
    expect(S3Client.prototype.send).not.toHaveBeenCalled();
  }, 120000);

  it('D-232 a file that no row names is counted on its third day, and nothing is removed', async () => {
    const { bucket, direct, rows } = await setup();
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [name, hours] of Object.entries({ 'new.mp4': 1, 'on-its-way.mp4': 47, 'lost.mp4': 50, 'kept.mp4': 50, 'old.mp4': 80 })) bucket.dates.set(name, new Date(Date.now() - hours * 3600_000));
    rows.push({ path: 'https://media.example.test/kept.mp4', size: 1 });
    expect(await direct.withoutRow()).toBe(1);
    expect(said.mock.calls).toEqual([['1 files in the bucket have no row']]);
    expect(vi.mocked(S3Client.prototype.send).mock.calls.map(([c]) => c.constructor.name)).not.toContain('DeleteObjectCommand');
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    expect(await direct.withoutRow()).toBe(0);
  }, 120000);

  it.each([
    ['refuses both', (bytes: number) => (bytes === 11 ? 200 : 403), true],
    ['takes a longer part', (bytes: number) => (bytes === 10 ? 403 : 200), false],
    ['refuses everything', () => 403, false],
  ])('D-232 the check of the length on the real bucket: it %s', async (_name, answer, good) => {
    const { bucket, direct } = await setup();
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => new Response(null, { status: answer(init.body.length) }));
    const lines: string[] = [];
    expect(await direct.checkLength((line: string) => lines.push(line))).toBe(good);
    expect(lines.join(' ')).toContain(good ? 'GOOD: the bucket takes only' : 'NOT GOOD');
    expect(lines.at(-1)).toBe('The made-up upload is removed. No file was made.');
    expect([bucket.open.size, bucket.files.size]).toEqual([0, 0]);
    vi.unstubAllGlobals();
  }, 120000);
});
