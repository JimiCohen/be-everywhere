import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { moveFiles, type AddressRow } from './move-files';

const load = (file: string) => import(/* @vite-ignore */ file);
const endpoint = process.env.POSTONCE_TEST_S3_ENDPOINT;
const shown = process.env.POSTONCE_TEST_S3_PUBLIC;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
// enough of an mp4 to be recognised, and two parts long (a part is at least 5 MB)
const MP4 = Buffer.concat([Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'), Buffer.alloc(6 * 1024 * 1024, 7)]);

const call = async (upload: any, endpointName: string, body: unknown) => {
  const res = { code: 0, body: undefined as any, status: (code: number) => ((res.code = code), res), json: (json: unknown) => ((res.body = json), res) };
  const given = await upload(endpointName, { body, org: { id: 'o' } }, res);
  return { code: res.code, body: res.body, given };
};

/**
 * Our storage code against a server that speaks the same protocol as the real bucket (D-215). Runs only with a
 * local one: `rclone serve s3` for the endpoint and `rclone serve http` on the same folder for the public address.
 */
describe.skipIf(!endpoint || !shown)('D-215 the bucket, against a local stand-in', () => {
  let storage: any;
  let upload: any;
  const look = async (url: string) => Buffer.from(await (await fetch(url)).arrayBuffer());

  beforeAll(async () => {
    const env = { JWT_SECRET: 'a-test-secret', STORAGE_PROVIDER: 'cloudflare', STORAGE_ENDPOINT: endpoint!, AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'testtest', BUCKET_NAME: 'media', CLOUDFLARE_BUCKET_URL: shown! };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const { UploadFactory } = await load('../../upload/upload.factory');
    ({ default: upload } = await load('../../upload/r2.uploader'));
    storage = UploadFactory.createStorage();
  }, 120000);
  afterAll(() => vi.unstubAllEnvs());

  it('D-215 a file sent through our server is stored, shown at its public address, and removed', async () => {
    const { path } = await storage.uploadFile({ buffer: PNG, mimetype: 'image/png', size: PNG.length });
    expect(storage.isStoredUrl(path)).toBe(true);
    expect((await look(path)).equals(PNG)).toBe(true);
    await storage.removeFile(path);
    expect((await fetch(path)).status).toBe(404);
  }, 60000);

  it('D-215 a long video sent as a stream arrives whole', async () => {
    const { path } = await storage.uploadStream(Readable.from([MP4]), 'video/mp4', 'mp4');
    expect((await look(path)).equals(MP4)).toBe(true);
  }, 60000);

  it('D-215 a picture from the editor is stored', async () => {
    const path = await storage.uploadSimple(`data:image/png;base64,${PNG.toString('base64')}`);
    expect((await look(path)).equals(PNG)).toBe(true);
  }, 60000);

  it('D-215 a video sent straight from the browser, in two parts, ends at our public address', async () => {
    const { body: made } = await call(upload, 'create-multipart-upload', { file: { name: 'clip.mp4' }, size: MP4.length, fileHash: 'x' });
    const parts = [MP4.subarray(0, 5 * 1024 * 1024), MP4.subarray(5 * 1024 * 1024)];
    const sent = [];
    for (const [at, part] of parts.entries()) {
      const { body } = await call(upload, 'sign-part', { ...made, partNumber: String(at + 1) });
      const res = await fetch(body.url, { method: 'PUT', body: new Uint8Array(part) });
      expect(res.status).toBe(200);
      sent.push({ PartNumber: at + 1, ETag: res.headers.get('etag') });
    }
    const { code, given } = await call(upload, 'complete-multipart-upload', { ...made, parts: sent });
    expect(code).toBe(0);
    expect(given.Location).toBe(`${shown}/${made.key}`);
    expect((await look(given.Location)).equals(MP4)).toBe(true);
  }, 60000);

  it('D-230 the bucket refuses a part that is longer or shorter than announced, and lists and removes what is not finished', async () => {
    const { body: made } = await call(upload, 'create-multipart-upload', { file: { name: 'clip.mp4' }, size: 11, fileHash: 'x' });
    const { body } = await call(upload, 'sign-part', { ...made, partNumber: '1' });
    for (const text of ['much too long a part', 'short']) expect((await fetch(body.url, { method: 'PUT', body: text })).status).toBe(403);
    const { openUploads, abortUpload } = await load('../../upload/r2.uploader');
    const open = (await openUploads()).find((u: { key: string }) => u.key === made.key);
    expect(open).toMatchObject({ uploadId: made.uploadId, startedAt: expect.any(Date) });
    await abortUpload(made.key, made.uploadId);
    expect((await openUploads()).filter((u: { key: string }) => u.key === made.key)).toEqual([]);
  }, 60000);

  it('D-232 the operator check says so too and leaves nothing, and the files of a time are listed', async () => {
    const { DirectUploadService } = await load('./direct-upload.service');
    const lines: string[] = [];
    expect(await new DirectUploadService({}, {}).checkLength((line: string) => lines.push(line))).toBe(true);
    expect(lines.at(-1)).toBe('The made-up upload is removed. No file was made.');
    const { path } = await storage.uploadFile({ buffer: PNG, mimetype: 'image/png', size: PNG.length });
    const { filesSince } = await load('../../upload/r2.uploader');
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    expect(await filesSince(at(-5), at(5))).toContain(path);
    expect(await filesSince(at(5), at(9))).toEqual([]);
  }, 60000);

  it('D-215 a file that is not what it says is refused and not kept', async () => {
    const { body: made } = await call(upload, 'create-multipart-upload', { file: { name: 'clip.mp4' }, size: 11, fileHash: 'x' });
    const { body } = await call(upload, 'sign-part', { ...made, partNumber: '1' });
    const res = await fetch(body.url, { method: 'PUT', body: 'not a video' });
    const { code } = await call(upload, 'complete-multipart-upload', { ...made, parts: [{ PartNumber: 1, ETag: res.headers.get('etag') }] });
    expect(code).toBe(400);
    expect((await fetch(`${shown}/${made.key}`)).status).toBe(404);
  }, 60000);

  it('D-215 the files of the disk move there', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'bucket-'));
    try {
      mkdirSync(join(folder, '2026/12/25'), { recursive: true });
      const name = `${Date.now().toString(16)}.png`;
      writeFileSync(join(folder, '2026/12/25', name), PNG);
      const row: AddressRow = { table: 'Media', id: 'm', column: 'path', text: `https://beeverywhere.org/uploads/2026/12/25/${name}`, waits: false };
      const lines: string[] = [];
      const done = await moveFiles({ apply: true, site: 'https://beeverywhere.org', folder, bucket: storage, rows: async () => [row], replace: async (r, text) => ((r.text = text), true), print: (line) => void lines.push(line) });
      expect(done, lines.join('\n')).toBe(true);
      expect(row.text).toBe(`${shown}/${name}`);
      expect((await look(row.text)).equals(PNG)).toBe(true);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60000);
});
