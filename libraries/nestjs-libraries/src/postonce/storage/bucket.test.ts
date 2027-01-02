import { spawn } from 'child_process';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { directName } from './direct-upload';

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = (file: string) => import(/* @vite-ignore */ file);
const R2 = { JWT_SECRET: 'a-test-secret', STORAGE_PROVIDER: 'cloudflare', STORAGE_ENDPOINT: '', CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_ACCESS_KEY: 'r2-key', CLOUDFLARE_SECRET_ACCESS_KEY: 'made-up', CLOUDFLARE_REGION: 'auto', CLOUDFLARE_BUCKETNAME: 'r2-bucket', CLOUDFLARE_BUCKET_URL: 'https://media.example.test' };
// the names `fly storage create` gives its secrets
const OTHER = { ...R2, STORAGE_ENDPOINT: 'https://storage.example.test', AWS_ACCESS_KEY_ID: 'fly-key', AWS_SECRET_ACCESS_KEY: 'made-up-too', BUCKET_NAME: 'fly-bucket' };

const answer = () => {
  const res = { code: 0, body: undefined as any, status: (code: number) => ((res.code = code), res), json: (body: unknown) => ((res.body = body), res) };
  return res;
};

describe('D-215 the address of the bucket is a setting', () => {
  beforeEach(() => void vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());
  const use = (env: Record<string, string>) => Object.entries(env).forEach(([name, value]) => vi.stubEnv(name, value));
  const signed = async () => {
    const { UploadFactory } = await load('../../upload/upload.factory');
    const { default: upload } = await load('../../upload/r2.uploader');
    const storage = UploadFactory.createStorage();
    const res = answer();
    await upload('sign-part', { org: { id: 'o' }, body: { key: `${directName('o', 9)}.mp4`, uploadId: 'u', partNumber: '1' } }, res);
    return [await storage.signDownloadUrl('a.mp4'), await storage.signUploadUrl('a.mp4', 'video/mp4'), res.body.url].map((url) => new URL(url));
  };

  it('D-215 without it everything goes to Cloudflare, with its settings, as before', async () => {
    use({ ...OTHER, STORAGE_ENDPOINT: '' });
    for (const url of await signed()) {
      expect(url.host).toBe('r2-bucket.acc.r2.cloudflarestorage.com');
      expect(url.searchParams.get('X-Amz-Credential')).toMatch(/^r2-key\//);
    }
  }, 120000);

  it('D-215 with it everything goes there, files sent straight from the browser too, with the settings Fly makes', async () => {
    use(OTHER);
    for (const url of await signed()) {
      expect(url.host).toBe('fly-bucket.storage.example.test');
      expect(url.searchParams.get('X-Amz-Credential')).toMatch(/^fly-key\/\d+\/auto\/s3\//);
      // one made while signing is of an empty file, and a bucket that checks it refuses every real one
      expect([...url.searchParams.keys()].filter((name) => /checksum-crc|checksum-algorithm/i.test(name))).toEqual([]);
    }
  }, 120000);

  it('D-215 the region and address that Fly sets for the AWS library change nothing, whatever they say', async () => {
    use({ ...OTHER, AWS_REGION: 'eu-west-1', AWS_ENDPOINT_URL_S3: 'https://other.example.test' });
    for (const url of await signed()) {
      expect(url.host).toBe('fly-bucket.storage.example.test');
      expect(url.searchParams.get('X-Amz-Credential')).toMatch(/^fly-key\/\d+\/auto\/s3\//);
    }
  }, 120000);

  it('D-215 the public address stays the one in front of every file name', async () => {
    use(OTHER);
    const { UploadFactory } = await load('../../upload/upload.factory');
    const storage = UploadFactory.createStorage();
    expect(storage.publicUrl('a.mp4')).toBe('https://media.example.test/a.mp4');
    expect(storage.isStoredUrl('https://media.example.test/a.mp4')).toBe(true);
  }, 120000);

  it('D-217 when the bucket fails, a person reads a plain sentence and nothing about the bucket', async () => {
    // nothing listens there, and no name has to be looked up
    use({ ...OTHER, STORAGE_ENDPOINT: 'http://127.0.0.1:9' });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { default: upload } = await load('../../upload/r2.uploader');
    const body = { key: `${directName('o', 9)}.mp4`, uploadId: 'u', parts: [] };
    for (const endpoint of ['list-parts', 'complete-multipart-upload', 'abort-multipart-upload']) {
      const res = answer();
      await upload(endpoint, { org: { id: 'o' }, body }, res);
      expect(res, endpoint).toMatchObject({ code: 500, body: { message: 'The storage did not take the file. Please try again.' } });
      expect(Object.keys(res.body), endpoint).toEqual(['message']);
    }
  }, 120000);
});

describe('D-215 the bucket is told which site may send files to it', () => {
  let server: Server;
  const asked: { method?: string; url?: string; body: string }[] = [];
  afterEach(() => new Promise((done) => server.close(done)));

  const run = async (status: number, env: Record<string, string> = {}) => {
    asked.length = 0;
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => (asked.push({ method: req.method, url: req.url, body }), res.writeHead(status).end()));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const root = join(__dirname, '../../../../..');
    const child = spawn(process.execPath, ['scripts/postonce-bucket-cors.mjs'], {
      cwd: root,
      env: { PATH: '/usr/bin:/bin', FRONTEND_URL: 'https://beeverywhere.org', BUCKET_NAME: 'fly-bucket', AWS_ACCESS_KEY_ID: 'fly-key', AWS_SECRET_ACCESS_KEY: 'made-up', AWS_ENDPOINT_URL_S3: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...env },
    });
    let said = '';
    child.stdout.on('data', (d) => (said += d));
    child.stderr.on('data', (d) => (said += d));
    return { code: await new Promise((done) => child.on('close', done)), said };
  };

  it('D-215 only our site, only reading and sending, and no value of a key in what it says', async () => {
    const { code, said } = await run(200);
    expect(code, said).toBe(0);
    expect(asked).toHaveLength(1);
    expect(asked[0].method).toBe('PUT');
    expect(asked[0].url).toMatch(/^\/fly-bucket\/?\?cors/);
    expect([...asked[0].body.matchAll(/<Allowed(Origin|Method|Header)>([^<]+)</g)].map(([, , value]) => value).sort()).toEqual(['Content-Type', 'GET', 'PUT', 'https://beeverywhere.org']);
    expect(asked[0].body).toContain('<ExposeHeader>ETag</ExposeHeader>');
    expect(said).not.toMatch(/fly-key|made-up/);
  }, 60000);

  it('D-215 a refusal is said and ends with an error, and a missing setting is named before anything is sent', async () => {
    const refused = await run(403);
    expect(refused.code).toBe(1);
    expect(refused.said).toMatch(/did not take the rule \(HTTP 403\)/);
    await new Promise((done) => server.close(done));
    const missing = await run(200, { BUCKET_NAME: '' });
    expect(missing.code).toBe(1);
    expect(missing.said).toMatch(/Missing: BUCKET_NAME/);
    expect(asked).toEqual([]);
  }, 60000);
});
