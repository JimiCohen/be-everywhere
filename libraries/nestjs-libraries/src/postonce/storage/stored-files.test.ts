import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = (file: string) => import(/* @vite-ignore */ file);
const SITE = 'https://beeverywhere.org';
const OTHERS = '/2026/12/25/abc123.png';

describe('D-176 only the exact address our storage gives a file counts as that file', () => {
  let LocalStorage: any;
  let UploadFactory: any;
  beforeAll(async () => {
    ({ LocalStorage } = await load('../../upload/local.storage'));
    ({ UploadFactory } = await load('../../upload/upload.factory'));
  }, 120000);
  afterEach(() => vi.unstubAllEnvs());

  it('D-176: another spelling of a file on this disk is not one of our addresses, so nobody can use it to remove that file', () => {
    vi.stubEnv('FRONTEND_URL', SITE);
    const storage = new LocalStorage('/uploads');
    expect(storage.isStoredUrl(`${SITE}/uploads${OTHERS}`)).toBe(true);
    // earlier versions kept the ending of the uploaded file as it was
    expect(storage.isStoredUrl(`${SITE}/uploads/2025/01/02/abc123.JPG`)).toBe(true);
    for (const path of [
      '/2026/12/./25/abc123.png',
      '/2026/12//25/abc123.png',
      '//2026/12/25/abc123.png',
      '/2026/12/24/../25/abc123.png',
      '/../uploads/2026/12/25/abc123.png',
      '/../x.png',
      `${OTHERS}?a=1`,
      `${OTHERS}#a`,
      '/2026/12/25/%61bc123.png',
      '/2026/12/25/',
      '/',
    ]) {
      expect(storage.isStoredUrl(`${SITE}/uploads${path}`), path).toBe(false);
    }
    expect(storage.isStoredUrl(`https://evil.test/uploads${OTHERS}`)).toBe(false);
    expect(storage.isStoredUrl('/etc/passwd')).toBe(false);
  });

  it('D-176: the same for cloud storage, which removes whatever the last part of the address names', () => {
    const env = { STORAGE_PROVIDER: 'cloudflare', CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_ACCESS_KEY: 'k', CLOUDFLARE_SECRET_ACCESS_KEY: 's', CLOUDFLARE_REGION: 'auto', CLOUDFLARE_BUCKETNAME: 'b', CLOUDFLARE_BUCKET_URL: 'https://files.test' };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const storage = UploadFactory.createStorage();
    expect(storage.isStoredUrl('https://files.test/abc123.png')).toBe(true);
    expect(storage.isStoredUrl('https://files.test/clip-1-source.mp4')).toBe(true);
    for (const path of ['/x/abc123.png', '/./abc123.png', '//abc123.png', '/abc123.png?a=1', '/abc123.png#a', '/%61bc123.png', '/', '/..']) {
      expect(storage.isStoredUrl(`https://files.test${path}`), path).toBe(false);
    }
    expect(storage.isReachable()).toBe(true);
  });

  it('D-176: a machine without the upload folder, or with an empty one, knows that it cannot see the files', () => {
    const folder = mkdtempSync(join(tmpdir(), 'postonce-uploads-'));
    try {
      expect(new LocalStorage(join(folder, 'missing')).isReachable()).toBe(false);
      expect(new LocalStorage(undefined).isReachable()).toBe(false);
      expect(new LocalStorage(folder).isReachable()).toBe(false);
      mkdirSync(join(folder, '2026'));
      writeFileSync(join(folder, '2026', 'a.png'), 'x');
      expect(new LocalStorage(folder).isReachable()).toBe(true);
      // the worker writes a converted picture into a folder of its own, which is not the one with the uploads
      vi.stubEnv('FLY_PROCESS_GROUP', 'worker');
      expect(new LocalStorage(folder).isReachable()).toBe(false);
      vi.stubEnv('FLY_PROCESS_GROUP', 'web');
      expect(new LocalStorage(folder).isReachable()).toBe(true);
      // the name the disk is attached to
      expect(readFileSync(join(__dirname, '../../../../../fly.toml'), 'utf8')).toMatch(/destination = "\/uploads"\n\s*processes = \["web"\]/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('D-176 a replaced file is removed only when no row of any workspace names it', () => {
  let StoredFilesService: any;
  beforeAll(async () => {
    ({ StoredFilesService } = await load('./stored-files.service'));
  }, 120000);
  const ours = (name: string) => `${SITE}/uploads/2026/12/25/${name}.png`;

  const build = (named: string[], over: Record<string, unknown> = {}) => {
    const removed: string[] = [];
    const asked: unknown[] = [];
    const service = new StoredFilesService({ named: async (...args: unknown[]) => (asked.push(args), named), ...over });
    service._storage = {
      isStoredUrl: (url: string) => url.startsWith(`${SITE}/uploads/`),
      removeFile: async (url: string) => void removed.push(url),
    };
    return { service, removed, asked };
  };

  it('D-176: what is named nowhere goes, what is still named or not ours stays', async () => {
    const { service, removed, asked } = build([ours('used')]);
    await service.removeUnused([ours('a'), ours('a'), ours('used'), null, undefined, '', 'https://platform.test/face.png']);
    expect(removed).toEqual([ours('a')]);
    // every workspace is asked, not only the one that replaced it
    expect(asked).toEqual([[{}, [ours('a'), ours('used')]]]);
  });

  it('D-168: the files of a workspace are those of our storage that no other workspace shows', async () => {
    const asked: unknown[] = [];
    const { service } = build([], {
      named: async (...args: unknown[]) => (asked.push(args), args.length > 1 ? [ours('shared')] : [ours('a'), ours('a'), ours('shared'), 'https://platform.test/face.png']),
    });
    expect(await service.onlyOf('org1')).toEqual([ours('a')]);
    expect(asked).toEqual([[{ organizationId: 'org1' }], [{ organizationId: { not: 'org1' } }, [ours('a'), ours('shared')]]]);
  });

  it('D-176: nothing of ours, nothing asked; and trouble never fails the connect it belongs to', async () => {
    const none = build([]);
    await none.service.removeUnused([null, 'https://platform.test/face.png']);
    expect(none.asked).toEqual([]);

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service, removed } = build([], { named: async () => { throw new Error('database'); } });
    await service.removeUnused([ours('a')]);
    // without an answer the file stays
    expect(removed).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe('D-176 a channel picture is stored, replaced and removed without touching anyone else’s file', () => {
  let IntegrationService: any;
  beforeAll(async () => {
    ({ IntegrationService } = await load('../../database/prisma/integrations/integration.service'));
  }, 120000);
  const ours = (name: string) => `${SITE}/uploads/2026/12/25/${name}.png`;

  const build = (current: string | null) => {
    const seen = { stored: [] as unknown[], removed: [] as unknown[], uploads: [] as string[], order: [] as string[] };
    const service = Object.assign(Object.create(IntegrationService.prototype), {
      // the caps and the suspension are asked first (D-193, D-194); this workspace passes
      _workspaceLimits: { mayConnect: async () => undefined },
      storage: { isStoredUrl: (url: string) => url.startsWith(`${SITE}/uploads/`), uploadSimple: async (url: string) => (seen.uploads.push(url), ours('new')) },
      _storedFiles: { removeUnused: async (paths: unknown[]) => void (seen.order.push('remove'), seen.removed.push(...paths.filter(Boolean))) },
      _refreshIntegrationService: { stopRefreshWorkflow: async (id: string) => void seen.order.push(`stop renewal ${id}`) },
      _integrationManager: { getSocialIntegration: () => ({ fetchPageInformation: async () => ({ id: 'page', name: 'Page', picture: 'https://platform.test/page.png' }) }) },
      _integrationRepository: {
        getPicture: async () => current,
        createOrUpdateIntegration: async (...args: unknown[]) => (seen.order.push('write'), seen.stored.push(args[4]), { id: 'ch1' }),
        getIntegrationById: async () => ({ id: 'ch1', providerIdentifier: 'youtube', internalId: 'i1', picture: current, inBetweenSteps: true, token: 't' }),
        getIntegrationByInternalId: async () => ({ id: 'ch2', providerIdentifier: 'youtube', picture: ours('page-before') }),
        checkForDeletedOnceAndUpdate: async () => undefined,
        updateIntegration: async () => (seen.order.push('write'), { id: 'ch1' }),
        countLiveChannelsSharingLogin: async () => 0,
        deleteChannel: async () => (seen.order.push('write'), { id: 'ch1' }),
      },
    });
    return { service, seen };
  };
  const connect = async (picture: string, current: string | null) => {
    const { service, seen } = build(current);
    expect(await service.createOrUpdateIntegration(undefined, false, 'org1', 'n', picture, 'social', 'i1', 'nostr', 't')).toEqual({ id: 'ch1' });
    return seen;
  };

  it('D-168: a token renewal keeps the stored picture instead of copying it', async () => {
    expect(await connect(ours('face'), ours('face'))).toMatchObject({ stored: [ours('face')], uploads: [], removed: [] });
  });

  it('D-176: a platform profile that names a file of our storage gets a copy: another workspace’s file never becomes this channel’s own', async () => {
    const foreign = ours('theirs');
    expect(await connect(foreign, ours('face'))).toMatchObject({ stored: [ours('new')], uploads: [foreign], removed: [ours('face')] });
    expect(await connect(foreign, null)).toMatchObject({ stored: [ours('new')], uploads: [foreign], removed: [] });
  });

  it('D-168: the one that was replaced is offered for removal after the row has the new one', async () => {
    const seen = await connect('https://platform.test/face.png', ours('old'));
    expect(seen).toMatchObject({ stored: [ours('new')], removed: [ours('old')], order: ['write', 'remove'] });
  });

  it('D-176: picking a page replaces the picture of the login, and of a channel that page already was', async () => {
    const { service, seen } = build(ours('login'));
    await service.saveProviderPage('org1', 'ch1', {});
    expect(seen.removed).toEqual([ours('login'), ours('page-before')]);
    expect(seen.order).toEqual(['write', 'remove']);
  });

  it('D-176: removing a channel removes its picture and ends its renewal job', async () => {
    const { service, seen } = build(ours('face'));
    await service.deleteChannel('org1', 'ch1');
    expect(seen.removed).toEqual([ours('face')]);
    expect(seen.order).toEqual(['stop renewal ch1', 'write', 'remove']);
  });

  it('D-176: a removed channel keeps its name for the record of its posts, not its picture or handle', async () => {
    const { IntegrationRepository } = await load('../../database/prisma/integrations/integration.repository');
    const update = vi.fn(async (_: { data: Record<string, unknown> }) => ({ id: 'ch1' }));
    await new IntegrationRepository({ model: { integration: { update } } }).deleteChannel('org1', 'ch1');
    expect(update.mock.calls[0][0].data).toEqual({ token: '', refreshToken: null, customInstanceDetails: null, picture: null, profile: null, deletedAt: expect.any(Date) });
  });

  it('D-204: where the platform asks for it, nothing that names a removed channel is kept', async () => {
    const { IntegrationRepository } = await load('../../database/prisma/integrations/integration.repository');
    const update = vi.fn(async (_: { data: Record<string, unknown> }) => ({ id: 'ch1' }));
    await new IntegrationRepository({ model: { integration: { update } } }).deleteChannel('org1', 'ch1', true);
    expect(update.mock.calls[0][0].data).toMatchObject({ name: 'Removed channel', internalId: expect.stringMatching(/^deleted_\w{20}$/), rootInternalId: null, picture: null, token: '' });
  });

  it('D-176: the renewal job is ended by its own name; one that is not there is fine', async () => {
    const { RefreshIntegrationService } = await load('../../integrations/refresh.integration.service');
    const ended: string[] = [];
    const service = new RefreshIntegrationService({}, {}, {
      client: { getRawClient: () => ({ workflow: { getHandle: (id: string) => ({ terminate: async () => { ended.push(id); throw new Error('not found'); } }) } }) },
    });
    await service.stopRefreshWorkflow('ch1');
    expect(ended).toEqual(['refresh_ch1']);
  });
});

describe('D-176 a video cover can be found again when the account is deleted', () => {
  it('D-176: a cover is stored with a row of its own that the library does not show', async () => {
    const { MediaService } = await load('../../database/prisma/media/media.service');
    const { MediaRepository } = await load('../../database/prisma/media/media.repository');
    const create = vi.fn(async (_: { data: Record<string, unknown> }) => ({ id: 'm1' }));
    const service = Object.assign(Object.create(MediaService.prototype), { _workspaceLimits: { mayUpload: () => undefined }, _mediaRepository: new MediaRepository({ model: { media: { create } } }) });
    await service.saveHiddenFile('org1', 'a.jpg', `${SITE}/uploads${OTHERS}`);
    expect(create.mock.calls[0][0].data).toMatchObject({ path: `${SITE}/uploads${OTHERS}`, deletedAt: expect.any(Date) });
    // and an ordinary upload is shown
    await service.saveFile('org1', 'a.jpg', `${SITE}/uploads${OTHERS}`);
    expect(create.mock.calls[1][0].data.deletedAt).toBeUndefined();
  }, 120000);
});

describe('D-213 after the move to the bucket the copies on the disk go too', () => {
  const BUCKET = 'https://media.test';
  let folder: string;
  let StoredFilesService: any;
  beforeAll(async () => {
    ({ StoredFilesService } = await load('./stored-files.service'));
  }, 120000);
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  /** `rows`: the addresses each workspace names. */
  const build = (rows: Record<string, string[]>) => {
    folder = mkdtempSync(join(tmpdir(), 'erase-disk-'));
    for (const [day, name] of [['25', 'aa.png'], ['26', 'bb.png'], ['26', 'cc.png']]) {
      mkdirSync(join(folder, '2026/12', day), { recursive: true });
      writeFileSync(join(folder, '2026/12', day, name), 'x');
    }
    vi.stubEnv('FRONTEND_URL', SITE);
    vi.stubEnv('UPLOAD_DIRECTORY', folder);
    const removed: string[] = [];
    const named = async ({ organizationId: who }: { organizationId?: string | { not: string } }, among?: string[]) =>
      Object.entries(rows)
        .filter(([org]) => !who || (typeof who === 'string' ? org === who : org !== who.not))
        .flatMap(([, paths]) => paths)
        .filter((path) => !among || among.includes(path));
    const service = new StoredFilesService({ named });
    service._storage = {
      isStoredUrl: (url: string) => url.startsWith(`${BUCKET}/`),
      publicUrl: (name: string) => `${BUCKET}/${name}`,
      isReachable: () => true,
      removeFile: async (url: string) => void removed.push(url),
    };
    const left = () => readdirSync(join(folder, '2026/12/25')).concat(readdirSync(join(folder, '2026/12/26'))).sort();
    const erase = async () => {
      for (const path of await service.onlyOf('gone')) await service.remove(path);
    };
    return { service, removed, left, erase };
  };

  it('D-213 erasing removes the disk file of an old address and of a bucket address, and the bucket file of both', async () => {
    const { removed, left, erase } = build({ gone: [`${SITE}/uploads/2026/12/25/aa.png`, `${BUCKET}/bb.png`], stays: [`${BUCKET}/dd.png`] });
    await erase();
    expect(left()).toEqual(['cc.png']);
    expect(removed.sort()).toEqual([`${BUCKET}/aa.png`, `${BUCKET}/bb.png`]);
    // again, as after an erasure that stopped halfway: what is gone is fine
    await erase();
    expect(left()).toEqual(['cc.png']);
  });

  it('D-213 a file another workspace shows by its other address stays in both places', async () => {
    const { removed, left, erase } = build({ gone: [`${BUCKET}/bb.png`], stays: [`${SITE}/uploads/2026/12/26/bb.png`] });
    await erase();
    expect(left()).toEqual(['aa.png', 'bb.png', 'cc.png']);
    expect(removed).toEqual([]);
  });

  it('D-213 a replaced picture goes from the disk as well', async () => {
    const { service, removed, left } = build({});
    await service.removeUnused([`${SITE}/uploads/2026/12/25/aa.png`]);
    expect(left()).toEqual(['bb.png', 'cc.png']);
    expect(removed).toEqual([`${BUCKET}/aa.png`]);
  });

  it('D-213 the worker, which has no such disk, does not erase; without a disk setting any machine can', () => {
    const { service } = build({});
    vi.stubEnv('FLY_PROCESS_GROUP', 'worker');
    expect(service.isReachable()).toBe(false);
    vi.stubEnv('UPLOAD_DIRECTORY', '');
    expect(service.isReachable()).toBe(true);
    vi.stubEnv('UPLOAD_DIRECTORY', '/uploads');
    vi.stubEnv('FLY_PROCESS_GROUP', 'web');
    expect(service.isReachable()).toBe(true);
  });
});
