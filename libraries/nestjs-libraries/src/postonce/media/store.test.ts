import { createHash } from 'crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { extname, join } from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NO_REMAKE, STORAGE_FULL, versionBytes } from '../account/workspace-limits';
import { StoredFilesService } from '../storage/stored-files.service';
import { RenditionRepository, RENDITION_LEASE_MS } from './rendition.repository';
import { RenditionService } from './rendition.service';
import { Fixture, makeFixtures, removeTempDirs } from './test-fixtures';

let fixtures: Fixture[];
let uploads: string;
const fx = (name: string) => fixtures.find((f) => f.name === name)!;
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

afterAll(() => removeTempDirs(fixtures, uploads));

beforeAll(async () => {
  fixtures = await makeFixtures();
  uploads = mkdtempSync(join(tmpdir(), 'postonce-uploads-'));
  process.env.FRONTEND_URL = 'https://beeverywhere.org';
  // the service takes its storage from UploadFactory, as the app does: local storage in this folder
  delete process.env.STORAGE_PROVIDER;
  process.env.UPLOAD_DIRECTORY = uploads;
}, 120_000);

/** A repository over in-memory tables, so the service is tested against the real Prisma call shapes. Every media id belongs to org-a. */
function fakeRepo() {
  const rows: Record<string, any>[] = [];
  const calls: { op: string; where: any; data?: any }[] = [];
  const library = new Map<string, { id: string; name: string; path: string }>();
  const keyOf = (w: any) => w.mediaId_platform_format_profileVersion_part_variant;
  const sameKey = (r: any, k: any) => r.mediaId === k.mediaId && r.platform === k.platform && r.format === k.format && r.profileVersion === k.profileVersion && r.part === k.part && (r.variant ?? '') === (k.variant ?? '');
  let tick = 0;
  const now = () => new Date(Date.now() + ++tick);
  const rendition = {
    findUnique: vi.fn(async ({ where }: any) => {
      calls.push({ op: 'findUnique', where });
      const row = rows.find((r) => sameKey(r, keyOf(where)) && r.organizationId === where.organizationId);
      return row ? { ...row } : null;
    }),
    create: vi.fn(async ({ data }: any) => {
      calls.push({ op: 'create', where: { organizationId: data.organizationId } });
      if (rows.some((r) => sameKey(r, data))) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      rows.push({ id: `r${rows.length + 1}`, ...data, updatedAt: data.updatedAt ?? now() });
      return { id: rows[rows.length - 1].id };
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      calls.push({ op: 'updateMany', where, data });
      const hit = rows.filter((r) => r.id === where.id && r.organizationId === where.organizationId && (!where.updatedAt || r.updatedAt.getTime() === where.updatedAt.getTime()));
      hit.forEach((r) => Object.assign(r, data, { updatedAt: data.updatedAt ?? now() }));
      return { count: hit.length };
    }),
    update: vi.fn(async ({ where, data }: any) => {
      calls.push({ op: 'update', where });
      const row = rows.find((r) => r.id === where.id && r.organizationId === where.organizationId);
      if (!row) throw Object.assign(new Error('Record to update not found.'), { code: 'P2025' });
      Object.assign(row, data, { updatedAt: now() });
      return { id: row.id };
    }),
    findMany: vi.fn(async ({ where }: any) => {
      calls.push({ op: 'findMany', where });
      return rows.filter((r) => r.organizationId === where.organizationId && r.mediaId === where.mediaId);
    }),
  };
  const media = {
    findFirst: vi.fn(async ({ where }: any) => {
      calls.push({ op: 'media.findFirst', where });
      if (where.organizationId !== 'org-a') return null;
      return library.get(where.id) ?? { id: where.id, name: 'x', path: 'x' };
    }),
    create: vi.fn(async ({ data }: any) => {
      const row = { id: `media-${library.size + 1}`, name: data.name, path: data.path };
      calls.push({ op: 'media.create', where: { organizationId: data.organization.connect.id } });
      library.set(row.id, row);
      return row;
    }),
  };
  return { repo: new RenditionRepository({ model: { rendition } } as never, { model: { media } } as never), rows, calls, library };
}

/** a workspace without a quota */
const free = { roomForVersions: async () => null } as never;

/** The real removal of files no row names, over the rows of the test. */
const files = (rows: Record<string, any>[]) =>
  new StoredFilesService({ named: async (_where: unknown, among: string[]) => among.filter((path) => rows.some((r) => r.publicUrl === path || r.coverPublicUrl === path)) } as never);
/** Every file in the storage of the tests. */
const onDisk = () => (readdirSync(uploads, { recursive: true } as never) as unknown as string[]).filter((name) => /\.\w+$/.test(name)).sort();

/** A quota over the rows of the test, as the real one counts them. */
const quotaOver = (rows: Record<string, any>[], storage: number) =>
  ({ roomForVersions: async () => ({ versions: 60 - rows.length, bytes: storage - rows.reduce((all, r) => all + versionBytes(r.probe), 0) }) }) as never;

describe('D-213 a version that fails leaves no file behind', () => {
  const video = (repo: RenditionRepository, rows: Record<string, any>[], id: string, more: object = {}, room: never = free) =>
    new RenditionService(repo, room, files(rows)).build('org-a', { id, path: fx('black-opening.mp4').path }, [{ platform: 'tiktok', format: 'video', ...more }]);

  it('D-213 a cover time past the end: nothing is stored, however often it is tried', async () => {
    const before = onDisk();
    const { repo, rows } = fakeRepo();
    for (let i = 0; i < 2; i++) expect((await video(repo, rows, 'cover-late', { coverAtSec: 999 }))[0]).toMatchObject({ status: 'failed', issues: [{ message: expect.stringMatching(/past the end/) }] });
    expect(onDisk()).toEqual(before);
  }, 60_000);

  it('D-213 when the cover cannot be stored or the row cannot be finished, what was stored is removed', async () => {
    const before = onDisk();
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows)) as any;
    const send = service._storage.uploadStream.bind(service._storage);
    let sent = 0;
    service._storage = Object.assign(Object.create(service._storage), { uploadStream: async (...args: unknown[]) => { if (++sent === 2) { (args[0] as { destroy(): void }).destroy(); throw new Error('storage away'); } return send(...args); } });
    const target = [{ platform: 'tiktok', format: 'video' }];
    expect((await service.build('org-a', { id: 'half', path: fx('black-opening.mp4').path }, target))[0].status).toBe('failed');
    expect(sent).toBe(2);
    expect(onDisk()).toEqual(before);

    vi.spyOn(repo, 'complete').mockRejectedValueOnce(new Error('taken over'));
    expect((await video(repo, rows, 'taken'))[0].status).toBe('failed');
    expect(onDisk()).toEqual(before);
  }, 60_000);

  it('D-213 when the row was finished but the answer was lost, its files stay', async () => {
    const { repo, rows } = fakeRepo();
    const complete = repo.complete.bind(repo);
    vi.spyOn(repo, 'complete').mockImplementationOnce(async (...args) => { await complete(...args); throw new Error('connection lost'); });
    vi.spyOn(repo, 'fail').mockRejectedValueOnce(new Error('connection lost'));
    await video(repo, rows, 'lost');
    expect(rows[0].status).toBe('completed');
    for (const url of [rows[0].publicUrl, rows[0].coverPublicUrl]) expect(existsSync(join(uploads, url.replace('https://beeverywhere.org/uploads', '')))).toBe(true);
  }, 60_000);

  it('D-213 the cover counts', async () => {
    const { repo, rows } = fakeRepo();
    expect((await video(repo, rows, 'count', {}, quotaOver(rows, 50 * 1024 * 1024)))[0].status).toBe('ready');
    const size = (url: string) => statSync(join(uploads, url.replace('https://beeverywhere.org/uploads', ''))).size;
    expect(versionBytes(rows[0].probe)).toBe(size(rows[0].publicUrl) + size(rows[0].coverPublicUrl));
  }, 60_000);

  it('D-213 two builds at once cannot both take the last of the space, and a refused one holds none', async () => {
    const first = fakeRepo();
    await video(first.repo, first.rows, 'size', {}, quotaOver(first.rows, 50 * 1024 * 1024));
    const one = versionBytes(first.rows[0].probe);
    const before = onDisk();
    const { repo, rows } = fakeRepo();
    const room = quotaOver(rows, Math.floor(one * 1.5));
    const done = (await Promise.all([video(repo, rows, 'race-1', {}, room), video(repo, rows, 'race-2', {}, room)])).flat().filter((r) => r.status === 'ready').length;
    expect(done).toBeLessThanOrEqual(1);
    expect(onDisk().length - before.length).toBe(done * 2);
    // both can be refused; then the space is free again and the next one fits
    if (!done) expect((await video(repo, rows, 'race-1', {}, room))[0].status).toBe('ready');
    expect(rows.reduce((all, r) => all + versionBytes(r.probe), 0)).toBeLessThanOrEqual(Math.floor(one * 1.5));
  }, 60_000);
});

describe('D-208 versions within a quota', () => {
  const quota = (bytes: number, versions = 5) => ({ roomForVersions: async () => ({ versions, bytes }) }) as never;
  const build = ({ repo, rows }: ReturnType<typeof fakeRepo>, room: never, more: object = {}) =>
    new RenditionService(repo, room, files(rows)).build('org-a', { id: 'media-q', path: fx('landscape-alpha.png').path }, [{ platform: 'instagram', format: 'image', ...more }]);

  it('D-208 one that does not fit any more is not stored, and its row says why', async () => {
    const fake = fakeRepo();
    const { rows } = fake;
    expect((await build(fake, quotaOver(rows, 10)))[0]).toMatchObject({ status: 'failed', issues: [{ message: STORAGE_FULL }] });
    expect(rows[0]).toMatchObject({ status: 'failed', error: STORAGE_FULL, publicUrl: null });
    // a refused one takes no space
    expect(versionBytes(rows[0].probe)).toBe(0);
    expect((await build(fake, quota(50 * 1024 * 1024, -1)))[0].status).toBe('failed');
  }, 60_000);

  it('D-208 a finished one is used again and never made again, also with other settings', async () => {
    const fake = fakeRepo();
    const { rows } = fake;
    const room = quota(50 * 1024 * 1024);
    expect((await build(fake, room))[0].status).toBe('ready');
    const url = rows[0].publicUrl;
    expect((await build(fake, room))[0]).toMatchObject({ status: 'ready', reused: true });
    for (const more of [{ replace: true }, { overrides: { 'ALL-11': false } }]) expect((await build(fake, room, more))[0]).toMatchObject({ status: 'failed', issues: [{ message: NO_REMAKE }] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'completed', publicUrl: url, error: NO_REMAKE });
  }, 60_000);
});

describe('rendition storage and records', () => {
  it('AR-4.1 renditions are stored through the configured storage provider beside the original, which is untouched', async () => {
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    const f = fx('landscape-alpha.png');
    const before = sha(f.path);
    const out = await service.build('org-a', { id: 'media-1', path: f.path }, [
      { platform: 'instagram', format: 'image' },
      { platform: 'tiktok', format: 'photo_post' },
    ]);
    expect(out.map((o) => o.status)).toEqual(['ready', 'ready']);
    expect(sha(f.path)).toBe(before);
    for (const row of rows) {
      expect(row).toMatchObject({ organizationId: 'org-a', mediaId: 'media-1', status: 'completed', progress: 100 });
      expect(row.publicUrl).toMatch(/^https:\/\/beeverywhere\.org\/uploads\/\d{4}\/\d{2}\/\d{2}\/[0-9a-f]+\.(jpg|jpeg|webp)$/);
      expect(existsSync(join(uploads, row.publicUrl.replace('https://beeverywhere.org/uploads', '')))).toBe(true);
      expect(row.probe.info.mime).toMatch(/^image\/(jpeg|webp)$/);
    }
  }, 60_000);

  it('AR-4.6 an over-length video is recorded as needing the owner, with the proposal, and nothing is stored', async () => {
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    const [r] = await service.build('org-a', { id: 'media-2', path: fx('long-100s.mp4').path }, [{ platform: 'facebook', format: 'reel' }]);
    expect(r.status).toBe('needs_attention');
    expect(rows[0]).toMatchObject({ status: 'paused', publicUrl: null });
    expect(rows[0].error).toMatch(/90/);
    expect(rows[0].proposal.options.length).toBe(2);
  }, 60_000);

  it('AR-4.6 an approved split stores one rendition per part', async () => {
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    const out = await service.build('org-a', { id: 'media-3', path: fx('long-100s.mp4').path }, [
      { platform: 'instagram', format: 'story', edit: { startSec: 0, endSec: 50 }, part: 1 },
      { platform: 'instagram', format: 'story', edit: { startSec: 50, endSec: 100 }, part: 2 },
    ]);
    expect(out.map((o) => o.status)).toEqual(['ready', 'ready']);
    expect(rows.map((r) => r.part)).toEqual([1, 2]);
    expect(rows.map((r) => r.edit)).toEqual([{ startSec: 0, endSec: 50 }, { startSec: 50, endSec: 100 }]);
  }, 120_000);

  it('a video rendition stores its cover frame too', async () => {
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    await service.build('org-a', { id: 'media-4', path: fx('black-opening.mp4').path }, [{ platform: 'tiktok', format: 'video' }]);
    expect(rows[0].coverFrameSec).toBeGreaterThan(0.9);
    expect(rows[0].coverPublicUrl).toMatch(/\.jpg$/);
    // the ALL-11 warnings travel with the record
    expect(rows[0].issues.map((i: any) => i.ruleId)).toContain('ALL-11');
  }, 60_000);

  it('AR-0.1 every rendition query is scoped by organization', async () => {
    const { repo, rows, calls } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    await service.build('org-a', { id: 'media-5', path: fx('square.webp').path }, [{ platform: 'x', format: 'image' }]);
    for (const c of calls) expect(c.where.organizationId, c.op).toBe('org-a');
    expect(await repo.listForMedia('org-b', 'media-5')).toEqual([]);
    expect((await repo.listForMedia('org-a', 'media-5')).length).toBe(1);
  }, 60_000);

  it('AR-0.1 another organization cannot start or take over renditions of media it does not own', async () => {
    const { repo } = fakeRepo();
    const key = { mediaId: 'm', platform: 'x', format: 'image', profileVersion: 1, part: 0 };
    await expect(repo.start('org-b', key, { requestKey: 'k' })).rejects.toThrow(/not found/);
    expect((await repo.start('org-a', key, { requestKey: 'k' })).id).toBeTruthy();
  });

  it('AR-4.1 a finished rendition is reused, not rebuilt or wiped, unless a rebuild is asked for', async () => {
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    const target = { platform: 'x', format: 'image' };
    const [first] = await service.build('org-a', { id: 'media-6', path: fx('square.webp').path }, [target]);
    const url = rows[0].publicUrl;
    const [again] = await service.build('org-a', { id: 'media-6', path: fx('square.webp').path }, [target]);
    expect(again).toMatchObject({ status: 'ready', reused: true, publicUrl: first.publicUrl });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'completed', publicUrl: url });
    const [rebuilt] = await service.build('org-a', { id: 'media-6', path: fx('square.webp').path }, [{ ...target, replace: true }]);
    expect(rebuilt.reused).toBeUndefined();
    expect(rows[0].status).toBe('completed');
    expect(rows[0].publicUrl).not.toBe(url);
  }, 60_000);

  it('AR-4.6 a changed request (another approved cut) is rebuilt, not answered with the old file', async () => {
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    const media = { id: 'media-7', path: fx('long-100s.mp4').path };
    const [a] = await service.build('org-a', media, [{ platform: 'instagram', format: 'story', edit: { startSec: 0, endSec: 50 } }]);
    const [b] = await service.build('org-a', media, [{ platform: 'instagram', format: 'story', edit: { startSec: 10, endSec: 40 } }]);
    expect(b.reused).toBeUndefined();
    expect(b.publicUrl).not.toBe(a.publicUrl);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'completed', publicUrl: b.publicUrl, edit: { startSec: 10, endSec: 40 } });
    expect(rows[0].probe.info.durationSec).toBeCloseTo(30, 0);
  }, 120_000);

  it('AR-4.1 a rebuild that stops for the owner keeps the earlier file live', async () => {
    const { repo, rows } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    const media = { id: 'media-8', path: fx('long-100s.mp4').path };
    const [ok] = await service.build('org-a', media, [{ platform: 'facebook', format: 'reel', edit: { startSec: 0, endSec: 90 } }]);
    expect(ok.status).toBe('ready');
    const [again] = await service.build('org-a', media, [{ platform: 'facebook', format: 'reel', replace: true }]);
    expect(again.status).toBe('needs_attention');
    expect(rows[0]).toMatchObject({ status: 'completed', publicUrl: ok.publicUrl });
    expect(rows[0].error).toMatch(/90/);
    expect(rows[0].proposal.options.length).toBe(2);
  }, 120_000);

  it('two builds of the same rendition never run at once; a stale build is taken over and cannot write after that', async () => {
    const { repo, rows } = fakeRepo();
    const key = { mediaId: 'm', platform: 'x', format: 'image', profileVersion: 1, part: 0 };
    const both = await Promise.allSettled([repo.start('org-a', key, { requestKey: 'k' }), repo.start('org-a', key, { requestKey: 'k' })]);
    expect(both.map((b) => b.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(String((both.find((b) => b.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/already being built/);
    const first = (both.find((b) => b.status === 'fulfilled') as PromiseFulfilledResult<any>).value;
    await expect(repo.start('org-a', key, { requestKey: 'k' })).rejects.toThrow(/already being built/);
    rows[0].updatedAt = first.claimedAt = new Date(Date.now() - RENDITION_LEASE_MS - 1000);
    const second = await repo.start('org-a', key, { requestKey: 'k' });
    expect(second.id).toBe(rows[0].id);
    await expect(repo.start('org-a', key, { requestKey: 'k' })).rejects.toThrow(/already being built/);
    await expect(repo.fail('org-a', first, { error: 'late' })).rejects.toThrow(/taken over/);
    await expect(repo.progress('org-a', first, 50)).rejects.toThrow(/taken over/);
    // the new build's own progress renews its lease and keeps its claim valid
    await repo.progress('org-a', second as any, 40);
    await repo.progress('org-a', second as any, 60);
    expect(rows[0].progress).toBe(60);
    expect(rows[0]).toMatchObject({ status: 'running', error: null });
  });
});

/** Puts a fixture into the local upload folder, as an upload would, and returns its public URL. */
function uploaded(name: string) {
  mkdirSync(join(uploads, '2026', '12', '16'), { recursive: true });
  const file = `${Math.random().toString(16).slice(2)}${extname(name)}`;
  copyFileSync(fx(name).path, join(uploads, '2026', '12', '16', file));
  return `https://beeverywhere.org/uploads/2026/12/16/${file}`;
}

describe('media jobs read files by ID from storage (AR-4.7)', () => {
  it('AR-4.7 a build by media ID reads the stored upload itself', async () => {
    const { repo, rows, library } = fakeRepo();
    library.set('lib-1', { id: 'lib-1', name: 'a.webp', path: uploaded('square.webp') });
    const [r] = await new RenditionService(repo, free, files(rows)).buildFromMedia('org-a', 'lib-1', [{ platform: 'instagram', format: 'image' }]);
    expect(r.status).toBe('ready');
    expect(rows[0]).toMatchObject({ mediaId: 'lib-1', status: 'completed' });
  }, 60_000);

  it('AR-0.1 a media row pointing outside this storage, or out of the upload folder, is never read', async () => {
    const { repo, rows, library } = fakeRepo();
    const service = new RenditionService(repo, free, files(rows));
    library.set('ext', { id: 'ext', name: 'x.jpg', path: 'https://example.com/x.jpg' });
    library.set('dots', { id: 'dots', name: 'hosts', path: 'https://beeverywhere.org/uploads/../../../../etc/hosts' });
    await expect(service.buildFromMedia('org-a', 'ext', [{ platform: 'x', format: 'image' }])).rejects.toThrow(/not in this account's storage/);
    await expect(service.buildFromMedia('org-a', 'dots', [{ platform: 'x', format: 'image' }])).rejects.toThrow(/not in this account's storage/);
    library.set('gone', { id: 'gone', name: 'gone.jpg', path: 'https://beeverywhere.org/uploads/2026/12/16/abc123.jpg' });
    await expect(service.buildFromMedia('org-a', 'gone', [{ platform: 'x', format: 'image' }])).rejects.toThrow(/could not be found/);
    await expect(service.buildFromMedia('org-b', 'ext', [{ platform: 'x', format: 'image' }])).rejects.toThrow(/not found/);
  }, 60_000);

  it('a long transcode reports progress as it goes and writes it to the record, which renews the lease', async () => {
    const { repo, rows, calls } = fakeRepo();
    const seen: number[] = [];
    await new RenditionService(repo, free, files(rows)).build('org-a', { id: 'media-9', path: fx('long-100s.mp4').path }, [{ platform: 'instagram', format: 'story', edit: { startSec: 0, endSec: 50 } }], (f) => seen.push(f));
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.every((f, i) => i === 0 || f >= seen[i - 1])).toBe(true);
    expect(seen.some((f) => f > 0 && f < 1)).toBe(true);
    expect(seen[seen.length - 1]).toBe(1);
    const writes = calls.filter((c) => c.op === 'updateMany' && typeof c.data?.progress === 'number' && c.data.progress < 100);
    expect(writes.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ status: 'completed', progress: 100 });
  }, 120_000);
});

describe('made media', () => {
  it('ALL-13 a quote card is stored and added to the media library', async () => {
    const { repo, rows, library } = fakeRepo();
    const r = await new RenditionService(repo, free, files(rows)).quoteCardToMedia('org-a', 'Post once.', 'instagram', 'image');
    expect(r.status).toBe('ready');
    expect(r.media!.path).toMatch(/^https:\/\/beeverywhere\.org\/uploads\/.+\.jpg$/);
    expect(existsSync(join(uploads, r.media!.path.replace('https://beeverywhere.org/uploads', '')))).toBe(true);
    expect([...library.values()]).toHaveLength(1);
  }, 30_000);

  it('AR-4.11 a document from library pictures is stored as a PDF and records its sources', async () => {
    const { repo, rows, library } = fakeRepo();
    const names = ['square.webp', 'wide.jpg', 'portrait-3x4.jpg', 'landscape-alpha.png', 'tall.png', 'cmyk.jpg'];
    const ids = names.map((n, i) => {
      library.set(`p${i}`, { id: `p${i}`, name: n, path: uploaded(n) });
      return `p${i}`;
    });
    const r = await new RenditionService(repo, free, files(rows)).buildDocument('org-a', ids, 'linkedin', 'document');
    expect(r.status).toBe('ready');
    expect(r.publicUrl).toMatch(/\.pdf$/);
    expect(rows[0]).toMatchObject({ mediaId: 'p0', platform: 'linkedin', format: 'document', status: 'completed', sources: ids });
    expect(rows[0].probe).toMatchObject({ pages: 6, mime: 'application/pdf' });
    const again = await new RenditionService(repo, free, files(rows)).buildDocument('org-a', ids, 'linkedin', 'document');
    expect(again.reused).toBe(true);
    // another set of pictures with the same first page is its own document, and a normal rendition of that picture stays apart
    const other = await new RenditionService(repo, free, files(rows)).buildDocument('org-a', ids.slice(0, 2), 'linkedin', 'document');
    expect(other.status).toBe('ready');
    expect(other.publicUrl).not.toBe(r.publicUrl);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ publicUrl: r.publicUrl, sources: ids });
  }, 60_000);
});
