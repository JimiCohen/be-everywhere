import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeReviewAccount } from './review-account';
import { isReviewWorkspace, newReviewId, openReview, workspaceRuns, REVIEW_CLOSED, REVIEW_DAYS } from './review-workspace';
import { AUTOPOST_OFF, COMPOSER_OFF, fileSizeCap, limitsFor, platformsFor, publicApiOn, STORAGE_FULL, UPLOADS_OFF, WORKSPACE_LIMITS } from './workspace-limits';
import { SuspensionRepository } from './suspension.repository';
import { WorkspaceLimitsService } from './workspace-limits.service';
import { WorkspaceUploadsGuard } from './workspace-uploads.guard';

const MB = 1024 * 1024;
const root = join(__dirname, '../../../../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const NOW = new Date('2026-12-30T10:00:00Z');
const ID = 'review-20261230-6f0e2d1c-1111-4222-8333-944445555666';
const OWNER = 'org_owner';
const setting = (id = ID, platforms = 'facebook,instagram,threads', until = '2027-02-15') => `${id};${platforms};${until}`;
const env = (value?: string, owner = OWNER) => ({ POSTONCE_OWNER_WORKSPACE_ID: owner, POSTONCE_REVIEW_WORKSPACE: value });
const said = (run: () => unknown) => Promise.resolve().then(run).then(() => 'allowed', (e: Error) => e.message);
const service = (has: { files?: number; bytes?: number; versions?: number; channels?: number; known?: boolean; postsToday?: number } = {}) => {
  const repository = {
    suspended: vi.fn(async () => false),
    channels: vi.fn(async () => has.channels ?? 0),
    hasChannel: vi.fn(async () => !!has.known),
    postsScheduledSince: vi.fn(async () => has.postsToday ?? 0),
    files: vi.fn(async () => has.files ?? 0),
    stored: vi.fn(async () => ({ bytes: has.bytes ?? 0, versions: has.versions ?? 0 })),
  };
  return { limits: new WorkspaceLimitsService(repository as never), repository };
};
const open = () => {
  vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', OWNER);
  vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', setting());
};

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('D-208 the setting opens one workspace, or nothing', () => {
  it('D-208 a right setting opens exactly the workspace it names, until the end of its last day in UTC', () => {
    expect(openReview(ID, env(setting()))).toEqual({ platforms: ['facebook', 'instagram', 'threads'], until: new Date('2027-02-16T00:00:00Z') });
    expect(openReview(ID, env(setting()), new Date('2027-02-15T23:59:59Z'))).not.toBeNull();
    expect(openReview(ID, env(setting()), new Date('2027-02-16T00:00:00Z'))).toBeNull();
    expect(openReview('review-20261230-another', env(setting()))).toBeNull();
  });

  it.each([
    ['no setting', undefined],
    ['no date', `${ID};facebook`],
    ['a date that does not exist', setting(ID, 'facebook', '2027-02-30')],
    ['a date written another way', setting(ID, 'facebook', '15-02-2027')],
    ['an unknown platform', setting(ID, 'facebook,x')],
    ['no platform', setting(ID, '')],
    ['a second entry', `${setting()};${setting()}`],
    ['a second entry after a comma', `${setting()},${setting()}`],
    ['more than 60 days after the account was made', setting(ID, 'facebook', '2027-03-01')],
  ])('D-208 %s: closed', (_name, value) => {
    expect(openReview(ID, env(value))).toBeNull();
    expect(limitsFor(ID, env(value))).toMatchObject({ channels: 0, postsPerDay: 0, uploads: false });
    expect(platformsFor(ID, env(value))).toEqual([]);
  });

  it('D-208 60 days is the longest, counted from the day the account was made, so an old setting never opens by itself later', () => {
    expect(REVIEW_DAYS).toBe(60);
    expect(openReview(ID, env(setting(ID, 'facebook', '2027-02-28')))).not.toBeNull();
    expect(openReview(ID, env(setting(ID, 'facebook', '2028-01-10')), new Date('2028-01-01T00:00:00Z'))).toBeNull();
  });

  it('D-208 the setting cannot loosen the owner’s or any other ordinary workspace', () => {
    for (const id of ['org_guest', OWNER, '6f0e2d1c-1111-4222-8333-944445555666']) {
      expect(isReviewWorkspace(id)).toBe(false);
      expect(openReview(id, env(setting(id)))).toBeNull();
    }
    expect(limitsFor('org_guest', env(setting('org_guest')))).toBe(WORKSPACE_LIMITS);
    expect(limitsFor(OWNER, env(setting(OWNER)))).toBeNull();
    // and naming it as the owner's does not free it either
    expect(limitsFor(ID, env(setting(), ID))).not.toBeNull();
  });
});

describe('D-208 what the open review workspace may do', () => {
  it('D-208 the three platforms, 5 channels, 20 posts a day, 20 files of at most 50 MB, 200 MB in all; the rest stays off', () => {
    expect(platformsFor(ID, env(setting()))).toEqual(['facebook', 'instagram', 'threads']);
    expect(platformsFor(ID, env(setting(ID, 'threads')))).toEqual(['threads']);
    expect(limitsFor(ID, env(setting()))).toMatchObject({ channels: 5, postsPerDay: 20, uploads: true, files: 20, fileSize: 50 * MB, storage: 200 * MB, versions: 60, publicApi: false, autopost: false });
    expect(publicApiOn(ID, env(setting()))).toBe(false);
    expect(fileSizeCap(ID, env(setting()))).toBe(50 * MB);
    expect(fileSizeCap(OWNER, env(setting()))).toBe(Infinity);
    expect(fileSizeCap(undefined, env(setting()))).toBe(Infinity);
  });

  it('D-208 an unproven Meta platform connects, X and Mastodon do not, and the calendar’s composer and autopost stay off', async () => {
    open();
    const { limits } = service();
    expect(await said(() => limits.mayConnect(ID, 'threads', 't1', 'Threads'))).toBe('allowed');
    expect(await said(() => limits.mayConnect(ID, 'x', 'x1', 'X'))).toContain('Connecting X is not switched on');
    expect(await said(() => limits.mayConnect(ID, 'mastodon', 'm1', 'Mastodon'))).toContain('Connecting Mastodon is not switched on');
    expect(await said(() => limits.mayUseOldComposer(ID))).toBe(COMPOSER_OFF);
    expect(await said(() => limits.mayUseAutopost(ID))).toBe(AUTOPOST_OFF);
    expect(await said(() => service({ channels: 5 }).limits.mayAddChannel(ID))).toContain('up to 5 channels');
  });

  it('D-208 after the last day nothing new is connected, stored or scheduled', async () => {
    open();
    vi.setSystemTime(new Date('2027-02-16T00:00:01Z'));
    const { limits } = service();
    expect(await said(() => limits.mayConnect(ID, 'threads', 't1', 'Threads'))).toBe(REVIEW_CLOSED);
    // a channel it already has gets no new token either
    expect(await said(() => service({ known: true }).limits.mayConnect(ID, 'threads', 't1', 'Threads'))).toBe(REVIEW_CLOSED);
    expect(await said(() => limits.mayAddChannel(ID))).not.toBe('allowed');
    expect(await said(() => limits.mayUpload(ID))).toBe(UPLOADS_OFF);
    expect(await limits.postsProblem(ID, 1)).toBe(REVIEW_CLOSED);
  });

  it('D-208 nothing is scheduled for after the last day', () => {
    open();
    const { limits } = service();
    expect(limits.dateProblem(ID, new Date('2027-02-15T23:00:00Z'))).toBeNull();
    expect(limits.dateProblem(ID, new Date('2027-02-16T00:00:00Z'))).toContain('15 Feb 2027');
    expect(limits.dateProblem('org_guest', new Date('2030-01-01T00:00:00Z'))).toBeNull();
    // asked where a post is scheduled and where the Failures screen moves one
    expect(read('libraries/nestjs-libraries/src/postonce/composer/schedule.service.ts')).toContain('this._limits.dateProblem(organizationId, plan.schedule.dueAt)');
    const scheduler = read('libraries/nestjs-libraries/src/postonce/publishing/scheduler.service.ts');
    const move = scheduler.slice(scheduler.indexOf('async reschedule('));
    expect(move.indexOf('afterReview(organizationId, slot.dueAt')).toBeGreaterThan(0);
    expect(move.indexOf('afterReview(organizationId, slot.dueAt')).toBeLessThan(move.indexOf('this.engine.reschedule('));
  });
});

describe('D-208 files of the review workspace are counted and measured', () => {
  const context = (id: string, handler: unknown, closers: (() => void)[] = [], destroyed = false) =>
    ({
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => ({ org: { id } }), getResponse: () => ({ destroyed, once: (_event: string, done: () => void) => closers.push(done) }) }),
    }) as never;
  let media: any, ours: any, clipping: any, third: any;
  beforeAll(async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const at = '@gitroom/backend/api/routes/';
    const files = ['media.controller', 'postonce-media.controller', 'clipping.controller', 'third-party.controller'].map((file) => at + file);
    const [a, b, c, d] = await Promise.all(files.map((file) => import(/* @vite-ignore */ file)));
    [media, ours, clipping, third] = [a.MediaController.prototype, b.PostOnceMediaController.prototype, c.ClippingController.prototype, d.ThirdPartyController.prototype];
  }, 180000);

  it('D-208 the two routes that measure a file are open, every other way to store one is not', async () => {
    open();
    const guard = new WorkspaceUploadsGuard(service().limits);
    for (const handler of [media.uploadServer, media.uploadSimple]) expect(await said(() => guard.canActivate(context(ID, handler)))).toBe('allowed');
    const closed = [media.generateVideo, media.generateImage, media.generateImageFromText, media.saveMedia, ours.document, ours.quoteCard, third.generate, third.importMedia];
    for (const handler of closed) expect(await said(() => guard.canActivate(context(ID, handler)))).toBe(UPLOADS_OFF);
    // a version of a stored file for one platform is no new file: it works with the quota used up
    expect(await said(() => new WorkspaceUploadsGuard(service({ files: 20 }).limits).canActivate(context(ID, ours.build)))).toBe('allowed');
    // straight to the bucket: every step is measured by DirectUploadService (D-230)
    expect(await said(() => guard.canActivate(context(ID, media.uploadFile)))).toBe('allowed');
    expect(await said(() => guard.canActivate(context('org_guest', media.uploadFile)))).toBe(UPLOADS_OFF);
    // the owner keeps all of them
    for (const handler of closed) expect(await said(() => guard.canActivate(context(OWNER, handler)))).toBe('allowed');
  });

  it('D-208 clipping stores files too, so it carries the guard', () => {
    const guarded = Object.getOwnPropertyNames(clipping).filter((name) => (Reflect.getMetadata('__guards__', clipping[name]) ?? []).includes(WorkspaceUploadsGuard));
    expect(guarded).toHaveLength(1);
  });

  it('D-208 the 21st file is refused, and uploads running at the same moment count', async () => {
    open();
    expect(await said(() => service({ files: 19 }).limits.mayUpload(ID))).toBe('allowed');
    expect(await said(() => service({ files: 20 }).limits.mayUpload(ID))).toContain('up to 20 files');
    const guard = new WorkspaceUploadsGuard(service({ files: 18 }).limits);
    const closers: (() => void)[] = [];
    const upload = () => said(() => guard.canActivate(context(ID, media.uploadServer, closers)));
    const together = await Promise.all([upload(), upload(), upload()]);
    expect(together.filter((answer) => answer === 'allowed')).toHaveLength(2);
    closers.forEach((done) => done());
    expect(await upload()).toBe('allowed');
  });

  it('D-208 a file announced as too big is refused in plain words before it is read', async () => {
    open();
    const guard = new WorkspaceUploadsGuard(service().limits);
    const announced = (id: string, bytes: number) =>
      ({ getHandler: () => media.uploadServer, switchToHttp: () => ({ getRequest: () => ({ org: { id }, headers: { 'content-length': String(bytes) } }), getResponse: () => ({ once: () => undefined }) }) }) as never;
    expect(await said(() => guard.canActivate(announced(ID, 51 * MB)))).toBe('Files here can be up to 50 MB. Nothing was stored.');
    expect(await said(() => guard.canActivate(announced(ID, 50 * MB + 500)))).toBe('allowed');
    expect(await said(() => guard.canActivate(announced(OWNER, 900 * MB)))).toBe('allowed');
  });

  it('D-208 a sender who left while the quota was read keeps no place', async () => {
    open();
    const guard = new WorkspaceUploadsGuard(service({ files: 19 }).limits);
    expect(await guard.canActivate(context(ID, media.uploadServer, [], true))).toBe(false);
    expect(await said(() => guard.canActivate(context(ID, media.uploadServer)))).toBe('allowed');
  });

  it('D-208 200 MB in all: every upload that runs counts as the largest one allowed', async () => {
    open();
    expect(await said(() => service({ bytes: 150 * MB }).limits.startUpload(ID))).toBe('allowed');
    expect(await said(() => service({ bytes: 150 * MB + 1 }).limits.startUpload(ID))).toBe(STORAGE_FULL);
    const { limits } = service({ bytes: 100 * MB });
    const together = await Promise.all([1, 2, 3].map(() => said(() => limits.startUpload(ID))));
    expect(together).toEqual(['allowed', 'allowed', STORAGE_FULL]);
    expect(await service({ bytes: 190 * MB, versions: 59 }).limits.roomForVersions(ID)).toEqual({ versions: 1, bytes: 10 * MB });
    expect(await service().limits.roomForVersions(OWNER)).toBeNull();
    expect(await service().limits.roomForVersions('org_guest')).toEqual({ versions: 0, bytes: 0 });
  });

  it('D-208 the generator makes no pictures for a workspace that may not store them, and spends nothing first', async () => {
    open();
    const file = '@gitroom/nestjs-libraries/agent/agent.graph.service';
    const { AgentGraphService } = await import(/* @vite-ignore */ file);
    const graph = new AgentGraphService({}, {}, {}, service().limits);
    const state = vi.spyOn(AgentGraphService, 'state').mockImplementation(() => {
      throw new Error('started');
    });
    for (const id of [ID, 'org_guest']) expect(await said(() => graph.start(id, { isPicture: true }))).toBe(UPLOADS_OFF);
    expect(await said(() => graph.start(ID, { isPicture: false }))).toBe('started');
    expect(await said(() => graph.start(OWNER, { isPicture: true }))).toBe('started');
    state.mockRestore();
  }, 180000);

  it('D-208 the media service counts a saved file, and makes or fetches none for it', async () => {
    open();
    const file = '@gitroom/nestjs-libraries/database/prisma/media/media.service';
    const { MediaService } = await import(/* @vite-ignore */ file);
    const make = (files: number) => {
      const repository = { saveFile: vi.fn(async () => ({ id: 'm1' })) };
      return { repository, media: new MediaService(repository, {}, {}, {}, {}, service({ files }).limits) };
    };
    const fetched = vi.spyOn(globalThis, 'fetch');
    const room = make(3);
    expect(await said(() => room.media.saveFile(ID, 'a.png', '/uploads/a.png'))).toBe('allowed');
    expect(await said(() => room.media.uploadFromUrl(ID, 'https://example.com/a.png'))).toBe(UPLOADS_OFF);
    expect(await said(() => room.media.generateImage('a tree', { id: ID }))).toBe(UPLOADS_OFF);
    expect(await said(() => room.media.generateVideo({ id: ID }, {}))).toBe(UPLOADS_OFF);
    const full = make(20);
    expect(await said(() => full.media.saveFile(ID, 'a.png', '/uploads/a.png'))).toContain('up to 20 files');
    expect(await said(() => full.media.saveHiddenFile(ID, 'a.png', '/uploads/a.png'))).toContain('up to 20 files');
    expect(full.repository.saveFile).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  }, 180000);

  it('D-208 a file over the cap is cut off while it streams in, whatever size it claims', async () => {
    const file = '@gitroom/nestjs-libraries/upload/custom.upload.validation';
    const { uploadStreamToStorage } = await import(/* @vite-ignore */ file);
    // an mp4 header, then zeros
    const video = new Uint8Array(64 * 1024);
    video.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32]);
    const storage = {
      uploadStream: async (body: AsyncIterable<Buffer>) => {
        let size = 0;
        for await (const chunk of body) size += chunk.length;
        return { filename: 'a.mp4', path: '/uploads/a.mp4', size };
      },
    };
    const send = (cap?: number) => uploadStreamToStorage(storage, new Blob([video]).stream(), 0, cap);
    expect((await send()).size).toBe(video.length);
    // the counted size is what the quota adds up
    expect(read('libraries/nestjs-libraries/src/upload/multer.stream.engine.ts')).toContain('size: uploaded.size');
    const controller = read('apps/backend/src/api/routes/media.controller.ts');
    expect(controller.match(/file\.size\n/g)).toHaveLength(3);
    expect(await said(() => send(32 * 1024))).toBe('File is too large.');
    expect(read('libraries/nestjs-libraries/src/upload/multer.stream.engine.ts')).toContain('fileSizeCap(');
  }, 180000);
});

describe('D-208 a shut account does nothing any more', () => {
  it('D-208 of the review workspaces only the open one is looked at, and only while it is open', () => {
    const others = { id: { not: { startsWith: 'review-' } } };
    expect(workspaceRuns(env(setting()), NOW)).toEqual({ suspendedAt: null, OR: [others, { id: ID }] });
    const shut = { suspendedAt: null, OR: [others] };
    expect(workspaceRuns(env(), NOW)).toEqual(shut);
    expect(workspaceRuns(env(setting()), new Date('2027-02-16T00:00:00Z'))).toEqual(shut);
    // the setting can open no ordinary workspace, and names none here either
    expect(workspaceRuns(env(setting('org_guest')), NOW)).toEqual(shut);
  });

  it('D-208 it counts as suspended for token renewal, posting and the public pages', async () => {
    const organization = { findUnique: vi.fn(async () => ({ suspendedAt: null })) };
    const post = { findUnique: vi.fn(async () => ({ organization: { id: ID, suspendedAt: null } })) };
    const repository = new SuspensionRepository({ model: { organization } } as never, {} as never, { model: { post } } as never, {} as never);
    open();
    expect([await repository.isSuspended(ID), await repository.postIsOfSuspended('p1')]).toEqual([false, false]);
    vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', '');
    expect([await repository.isSuspended(ID), await repository.postIsOfSuspended('p1')]).toEqual([true, true]);
    expect(await repository.isSuspended('org_guest')).toBe(false);
  });
});

describe('D-196 D-208 no address of MCP lets a capped workspace in', () => {
  it('D-196 a guest and a shut or open review workspace are refused on /mcp, /mcp/:id, /sse/:id and /message/:id', async () => {
    open();
    vi.stubEnv('FRONTEND_URL', 'https://example.org');
    // asked for when the file loads, never connected to
    vi.stubEnv('DATABASE_URL', 'postgresql://nobody@127.0.0.1:1/none');
    vi.stubEnv('NEXT_PUBLIC_BACKEND_URL', 'https://example.org/api');
    const file = '@gitroom/nestjs-libraries/chat/start.mcp';
    const { startMcp } = await import(/* @vite-ignore */ file);
    const routes = new Map<string, (req: unknown, res: unknown, next: () => void) => Promise<void>>();
    const services: Record<string, unknown> = {
      MastraService: { mastra: async () => ({ getAgent: () => ({ listTools: async () => ({}) }) }) },
      OrganizationService: { getOrgByApiKey: async (key: string) => ({ id: key }) },
      OAuthService: {},
      LoadToolsService: { loadTools: async () => ({}) },
      McpRelayService: { tools: () => ({}) },
    };
    await startMcp({
      get: (token: { name: string }) => services[token.name] ?? {},
      use: (paths: string | string[], handler: never) => [paths].flat().forEach((path) => routes.set(path, handler)),
    });
    const ask = async (path: string, key: string) => {
      const answer = { status: 0 };
      const res = { setHeader: () => undefined, sendStatus: () => undefined, status: (code: number) => ((answer.status = code), { send: () => undefined, json: () => undefined }) };
      await routes.get(path)!({ path: '/', method: 'POST', params: { id: key }, headers: { authorization: `Bearer ${key}` } }, res, () => undefined);
      return answer.status;
    };
    for (const shut of [false, true]) {
      if (shut) vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', '');
      for (const key of ['org_guest', ID]) {
        expect(await ask('/mcp', key)).toBe(401);
        for (const path of ['/mcp/:id', '/sse/:id', '/message/:id']) expect(await ask(path, key), `${path} ${key}`).toBe(400);
      }
    }
  }, 180000);
});

describe('D-208 the account is alone, and its sign-in ends with it', () => {
  let AuthMiddleware: any, AuthService: any;
  beforeAll(async () => {
    const [middleware, helper] = ['@gitroom/backend/services/auth/auth.middleware', '@gitroom/helpers/auth/auth.service'];
    ({ AuthMiddleware } = await import(/* @vite-ignore */ middleware));
    ({ AuthService } = await import(/* @vite-ignore */ helper));
  }, 180000);

  const member = (id: string, role = 'SUPERADMIN') => ({ id, apiKey: 'key', suspendedAt: null, users: [{ role, disabled: false }] });
  const ask = async (memberOf: unknown[], showorg?: string) => {
    vi.spyOn(AuthService, 'verifyJWT').mockReturnValue({ id: 'u1' });
    const middleware = new AuthMiddleware({ getOrgsByUserId: async () => memberOf }, { getUserById: async () => ({ id: 'u1', activated: true }) });
    const answer = { code: 0, body: null as unknown };
    const res: any = { cookie: vi.fn(), header: vi.fn(), send: vi.fn(), json: (body: unknown) => (answer.body = body) };
    res.status = (code: number) => ((answer.code = code), res);
    const req: any = { method: 'GET', headers: {}, cookies: { auth: 'token', showorg } };
    const next = vi.fn();
    await middleware.use(req, res, next);
    vi.restoreAllMocks();
    return { ...answer, passed: next.mock.calls.length === 1, org: req.org?.id };
  };

  it('D-208 it signs in while open, and every request is refused once the last day is over or the setting is gone', async () => {
    open();
    expect(await ask([member(ID)])).toMatchObject({ passed: true, org: ID });
    vi.setSystemTime(new Date('2027-02-16T00:00:01Z'));
    expect(await ask([member(ID)])).toMatchObject({ passed: false, code: 403, body: { message: REVIEW_CLOSED } });
    vi.setSystemTime(NOW);
    vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', '');
    expect(await ask([member(ID)])).toMatchObject({ passed: false, code: 403 });
    expect(await ask([member('org_guest')])).toMatchObject({ passed: true, org: 'org_guest' });
  });

  it('D-208 even with a second membership in the database it reaches only its own workspace', async () => {
    open();
    expect((await ask([member('org_guest', 'USER'), member(ID)])).org).toBe(ID);
    expect(await ask([member('org_guest', 'USER'), member(ID)], 'org_guest')).toMatchObject({ passed: false, code: 403 });
    expect(read('apps/backend/src/api/routes/users.controller.ts')).toContain('reviewOnly(await this._orgService.getOrgsByUserId(user.id))');
  });

  it('D-208 it invites nobody', async () => {
    const file = '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
    const { OrganizationService } = await import(/* @vite-ignore */ file);
    const sendEmail = vi.fn();
    const organizations = new OrganizationService({}, { sendEmail });
    const invite = () => organizations.inviteTeamMember({ id: ID, name: 'Review' }, { email: 'a@example.com' }, { email: 'b@example.com', role: 'USER', sendEmail: true });
    expect(await said(invite)).toContain('has no team');
    expect(sendEmail).not.toHaveBeenCalled();
  }, 180000);
});

describe('D-208 the command', () => {
  const run = async (options: { address?: string; apply?: boolean; taken?: boolean; other?: string | null } = {}) => {
    const lines: string[] = [];
    const create = vi.fn(async (_account: { id: string; email: string }) => undefined);
    await makeReviewAccount({
      address: options.address ?? 'Reviewer@Example.com',
      apply: !!options.apply,
      hasAccount: async () => !!options.taken,
      other: async () => options.other ?? null,
      create,
      print: (line) => lines.push(line),
      now: NOW,
    });
    return { said: lines.join('\n'), create };
  };

  it('D-208 changes nothing without --apply', async () => {
    const { said: text, create } = await run();
    expect(create).not.toHaveBeenCalled();
    expect(text).toContain('Dry run: nothing was changed');
  });

  it('D-208 with --apply makes one account and prints the setting that opens it, and that setting works', async () => {
    const { said: text, create } = await run({ apply: true });
    expect(create).toHaveBeenCalledTimes(1);
    const account = create.mock.calls[0][0];
    expect(account.email).toBe('reviewer@example.com');
    expect(Object.keys(account).sort()).toEqual(['email', 'id']);
    const value = text.match(/POSTONCE_REVIEW_WORKSPACE=(\S+)/)![1];
    expect(openReview(account.id, env(value), NOW)?.platforms).toEqual(['facebook', 'instagram', 'threads']);
    expect(text).toMatch(/web and the worker machine both need it/);
    expect(text).toContain('postonce:reset-link');
    expect(text.toLowerCase()).not.toContain('password is');
    expect(text).not.toMatch(/[—–]/);
  });

  it('D-208 refuses an address that has an account, a second review account and a line that is no address', async () => {
    for (const options of [{ taken: true }, { other: ID }, { address: 'nobody' }]) {
      const { said: text, create } = await run({ apply: true, ...options });
      expect(create).not.toHaveBeenCalled();
      expect(text).toContain('Nothing was changed.');
    }
  });

  it('D-208 every ID it makes is a review ID with its own day', () => {
    expect(isReviewWorkspace(newReviewId(NOW))).toBe(true);
    expect(newReviewId(NOW)).toMatch(/^review-20261230-/);
    expect(newReviewId(NOW)).not.toBe(newReviewId(NOW));
  });

  it('D-208 it is registered with the other commands', () => {
    expect(read('apps/commands/src/command.module.ts')).toContain('ReviewAccount,');
    expect(read('apps/commands/src/tasks/review.account.ts')).toContain("command: 'postonce:review-account <address>'");
    expect(read('apps/commands/src/tasks/review.account.ts')).toContain("randomBytes(32).toString('hex')");
  });
});
