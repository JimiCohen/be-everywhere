import 'reflect-metadata';
import { readFileSync } from 'fs';
import { HOME_AFTER_SIGN_IN } from './home';
import { AUTOPOST_OFF, COMPOSER_OFF, platformsFor, PUBLIC_API_OFF, publicApiOn } from './workspace-limits';
import { join } from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = join(__dirname, '../../../../..');
import { limitsFor, UPLOADS_OFF, WORKSPACE_LIMITS } from './workspace-limits';
import { WorkspaceLimitsService } from './workspace-limits.service';
import { WorkspaceUploadsGuard } from './workspace-uploads.guard';
import { POST_IMAGE, POST_SETTINGS } from '../composer/schedule.plan';
import { approvalHash, approvedContentOf } from '../publishing/approval';
import { ownerVoiceProfile } from '../voice/voice-profile';

const OWNER = 'org_owner';
const said = (run: () => unknown) => Promise.resolve().then(run).then(() => 'allowed', (e: Error) => e.message);

const limits = (has: { channels?: number; known?: string[]; postsToday?: number } = {}) => {
  const repository = {
    channels: vi.fn(async () => has.channels ?? 0),
    suspended: vi.fn(async () => false),
    hasChannel: vi.fn(async (_org: string, provider: string, internalId: string) => (has.known ?? []).includes(`${provider}:${internalId}`)),
    postsScheduledSince: vi.fn(async () => has.postsToday ?? 0),
  };
  return { service: new WorkspaceLimitsService(repository as never), repository };
};

beforeEach(() => vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', OWNER));
afterEach(() => vi.unstubAllEnvs());

describe('D-193 the caps come from one settings file and spare only the owner’s workspace', () => {
  it('D-193 the settings: 5 channels, 20 posts a day, uploads off, X off', () => {
    expect(WORKSPACE_LIMITS).toEqual({ channels: 5, postsPerDay: 20, uploads: false, platformsOff: ['x'], publicApi: false, autopost: false });
  });

  it('D-193 the owner’s workspace has no caps, every other one has them', () => {
    expect(limitsFor(OWNER, { POSTONCE_OWNER_WORKSPACE_ID: OWNER })).toBeNull();
    expect(limitsFor('org_guest', { POSTONCE_OWNER_WORKSPACE_ID: OWNER })).toBe(WORKSPACE_LIMITS);
  });

  it('D-193 with no owner named the caps hold for every workspace, the safe side', () => {
    expect(limitsFor(OWNER, {})).toBe(WORKSPACE_LIMITS);
    expect(limitsFor('', { POSTONCE_OWNER_WORKSPACE_ID: ' ' })).toBe(WORKSPACE_LIMITS);
  });
});

describe('D-193 uploads are off for every workspace but the owner’s, on the server', () => {
  const request = (org: unknown) => ({ getHandler: () => () => undefined, switchToHttp: () => ({ getRequest: () => ({ org }) }) }) as never;

  it('D-193 the guard refuses a guest workspace and lets the owner’s through', async () => {
    const guard = new WorkspaceUploadsGuard(limits().service);
    expect(await said(() => guard.canActivate(request({ id: 'org_guest' })))).toBe(UPLOADS_OFF);
    expect(await said(() => guard.canActivate(request({ id: OWNER })))).toBe('allowed');
  });

  describe('every route that stores a file carries the guard', () => {
    const controllers: Record<string, any> = {};
    beforeAll(async () => {
      // Loaded by name: upstream files are outside the strict PostOnce type check
      const files = ['@gitroom/backend/api/routes/media.controller', '@gitroom/backend/public-api/routes/v1/public.integrations.controller', '@gitroom/backend/api/routes/postonce-media.controller', '@gitroom/backend/api/routes/media.widget.controller', '@gitroom/backend/api/routes/third-party.controller'];
      const [media, api, ours, widget, third] = await Promise.all(files.map((file) => import(/* @vite-ignore */ file)));
      Object.assign(controllers, { media: media.MediaController, api: api.PublicIntegrationsController, ours: ours.PostOnceMediaController, widget: widget.MediaWidgetController, third: third.ThirdPartyController });
    }, 180000);

    it.each([
      ['media', 'generateVideo'], ['media', 'generateImage'], ['media', 'generateImageFromText'], ['media', 'uploadServer'],
      ['media', 'saveMedia'], ['media', 'uploadSimple'], ['media', 'uploadFile'],
      ['api', 'uploadSimple'], ['api', 'uploadsFromUrl'], ['api', 'generateVideo'],
      ['ours', 'build'], ['ours', 'document'], ['ours', 'quoteCard'],
      ['widget', 'upload'], ['third', 'generate'], ['third', 'importMedia'],
    ])('D-193 %s.%s', (controller, method) => {
      const handler = controllers[controller].prototype[method];
      expect(handler, `${controller}.${method} exists`).toBeTypeOf('function');
      expect(Reflect.getMetadata('__guards__', handler)).toContain(WorkspaceUploadsGuard);
    });
  });
});

describe('D-193 a file is refused where it is saved too, for callers that are not a guarded route', () => {
  it('D-193 the media service stores nothing for a guest: a saved file, a hidden file, a file from an address', async () => {
    const file = '@gitroom/nestjs-libraries/database/prisma/media/media.service';
    const { MediaService } = await import(/* @vite-ignore */ file);
    const repository = { saveFile: vi.fn(async () => ({ id: 'm1' })) };
    const fetched = vi.spyOn(globalThis, 'fetch');
    const media = new MediaService(repository, {}, {}, {}, {}, limits().service);
    expect(await said(() => media.saveFile('org_guest', 'a.png', '/uploads/a.png'))).toBe(UPLOADS_OFF);
    expect(await said(() => media.saveHiddenFile('org_guest', 'a.png', '/uploads/a.png'))).toBe(UPLOADS_OFF);
    expect(await said(() => media.uploadFromUrl('org_guest', 'https://example.com/big.mp4'))).toBe(UPLOADS_OFF);
    expect(await said(() => media.saveUploadedFile('org_guest', 'a.png', '/uploads/a.png'))).toBe(UPLOADS_OFF);
    expect(repository.saveFile).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
    expect(await said(() => media.saveFile(OWNER, 'a.png', '/uploads/a.png'))).toBe('allowed');
    vi.restoreAllMocks();
  }, 180000);
});

describe('D-193 channels: a cap on how many, and X off, asked where a channel is saved', () => {
  it('D-193 a guest workspace cannot connect X, by its provider identifier', async () => {
    const { service } = limits();
    expect(await said(() => service.mayConnect('org_guest', 'x', 'x-123', 'X'))).toBe('Connecting X is not switched on for this workspace yet.');
    expect(await said(() => service.mayConnect('org_guest', 'mastodon', 'm-1'))).toBe('allowed');
  });

  it('D-193 the sixth channel is refused, the fifth is not', async () => {
    expect(await said(() => limits({ channels: 4 }).service.mayConnect('org_guest', 'mastodon', 'm-5'))).toBe('allowed');
    expect(await said(() => limits({ channels: 5 }).service.mayConnect('org_guest', 'mastodon', 'm-6'))).toContain('up to 5 channels');
  });

  it('D-193 a channel the workspace already has is never refused, so its token can be renewed', async () => {
    const full = limits({ channels: 5, known: ['mastodon:m-1', 'x:x-old'] });
    expect(await said(() => full.service.mayConnect('org_guest', 'mastodon', 'm-1'))).toBe('allowed');
    expect(await said(() => full.service.mayConnect('org_guest', 'x', 'x-old'))).toBe('allowed');
  });

  it('D-193 a channel of another platform with the same ID does not open X', async () => {
    const { service } = limits({ known: ['mastodon:12345'] });
    expect(await said(() => service.mayConnect('org_guest', 'x', '12345', 'X'))).toBe('Connecting X is not switched on for this workspace yet.');
  });

  it('D-193 every extra page of one connection is one more channel', async () => {
    expect(await said(() => limits({ channels: 4 }).service.mayAddChannel('org_guest'))).toBe('allowed');
    expect(await said(() => limits({ channels: 5 }).service.mayAddChannel('org_guest'))).toContain('up to 5 channels');
    expect(await said(() => limits({ channels: 50 }).service.mayAddChannel(OWNER))).toBe('allowed');
    const source = readFileSync(join(root, 'libraries/nestjs-libraries/src/database/prisma/integrations/integration.service.ts'), 'utf8');
    const pages = source.slice(source.indexOf('async saveProviderPages('));
    expect(pages.indexOf('mayAddChannel(org)')).toBeGreaterThan(0);
    expect(pages.indexOf('mayAddChannel(org)')).toBeLessThan(pages.indexOf('copyInBetweenIntegration('));
  });

  it('D-193 the owner’s workspace is asked nothing', async () => {
    const { service, repository } = limits({ channels: 99 });
    expect(await said(() => service.mayConnect(OWNER, 'x', 'x-new'))).toBe('allowed');
    expect(repository.channels).not.toHaveBeenCalled();
  });

  it('D-193 saving a channel asks the caps first and stores nothing when they refuse', async () => {
    const file = '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
    const { IntegrationService } = await import(/* @vite-ignore */ file);
    const repository = { getPicture: vi.fn(), createOrUpdateIntegration: vi.fn() };
    const manager = { getSocialIntegration: () => ({ name: 'X' }) };
    const service = new IntegrationService(repository, {}, manager, {}, {}, {}, {}, {}, limits().service);
    const save = () => service.createOrUpdateIntegration(undefined, false, 'org_guest', 'Name', undefined, 'social', 'x-123', 'x', 'token');
    expect(await said(save)).toBe('Connecting X is not switched on for this workspace yet.');
    expect(repository.createOrUpdateIntegration).not.toHaveBeenCalled();
  }, 180000);
});

describe('D-193 posts per day', () => {
  it('D-193 counts from the start of the UTC day and refuses what would pass 20', async () => {
    const { service, repository } = limits({ postsToday: 18 });
    const now = new Date('2026-12-28T15:30:00Z');
    expect(await service.postsProblem('org_guest', 2, now)).toBeNull();
    expect(await service.postsProblem('org_guest', 3, now)).toContain('up to 20 posts a day');
    expect(repository.postsScheduledSince).toHaveBeenCalledWith('org_guest', new Date('2026-12-28T00:00:00Z'));
    expect(await service.postsProblem(OWNER, 500, now)).toBeNull();
  });

  it('D-193 Schedule writes nothing when the day’s cap is passed, and says why', async () => {
    const channel = { id: 'bs', platform: 'bluesky', name: 'Bluesky account', picture: null, disabled: false, refreshNeeded: false, inBetweenSteps: false };
    const caption = 'Morning ride.';
    const body = { localTime: '2099-01-01T09:00', timeZone: 'Europe/London', variants: [{ integrationId: 'bs', caption, confirmations: [], approvedHash: approvalHash(approvedContentOf({ content: caption, image: POST_IMAGE, settings: POST_SETTINGS })) }] };
    // Loaded by name: the schedule service imports upstream files, which are outside the strict PostOnce type check
    const file = '../composer/schedule.service';
    const { ScheduleService } = await import(/* @vite-ignore */ file);
    const create = vi.fn(async () => ({ composedPostId: 'c1', targets: [] }));
    const schedule = (postsToday: number) =>
      new ScheduleService(
        { channels: async () => [channel], create } as never,
        { get: (p: string) => (p === 'bluesky' ? {} : undefined), displayName: (p: string) => p } as never,
        { get: async () => ownerVoiceProfile } as never,
        { forOrganization: async () => () => ({ handles: [], knownHandles: null }) } as never,
        {} as never,
        limits({ postsToday }).service,
      ).schedule('org_guest', 'user_1', body);

    const refused = await schedule(20);
    expect(refused.created).toBeNull();
    expect(refused.plan.ok).toBe(false);
    expect(refused.plan.problems[0]).toContain('up to 20 posts a day');
    expect(create).not.toHaveBeenCalled();

    expect((await schedule(19)).created).not.toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('D-195 an invited person lands on Schedule, writes there, and is offered only platforms that work', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('D-195 a capped workspace may connect only platforms proven on live, minus the ones switched off', () => {
    expect(platformsFor('org_guest', { POSTONCE_OWNER_WORKSPACE_ID: OWNER }, ['mastodon', 'x', 'bluesky'])).toEqual(['mastodon', 'bluesky']);
    expect(platformsFor('org_guest', { POSTONCE_OWNER_WORKSPACE_ID: OWNER })).toEqual(['mastodon']);
    expect(platformsFor(OWNER, { POSTONCE_OWNER_WORKSPACE_ID: OWNER })).toBeNull();
  });

  it('D-195 a platform with a publisher that is not proven yet is refused where the channel is saved', async () => {
    vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', OWNER);
    expect(await said(() => limits().service.mayConnect('org_guest', 'bluesky', 'b-1', 'Bluesky'))).toBe('Connecting Bluesky is not switched on for this workspace yet.');
    expect(await said(() => limits().service.mayConnect('org_guest', 'mastodon', 'm-9', 'Mastodon'))).toBe('allowed');
    expect(await said(() => limits().service.mayConnect(OWNER, 'bluesky', 'b-1', 'Bluesky'))).toBe('allowed');
  });

  it('D-195 the add-channel list shows a capped workspace only those platforms, told by /user/self', () => {
    expect(readFileSync(join(root, 'apps/backend/src/api/routes/users.controller.ts'), 'utf8')).toContain('guestPlatforms: this._workspaceLimits.platforms(organization.id)');
    const list = readFileSync(join(root, 'apps/frontend/src/components/launches/add.provider.component.tsx'), 'utf8');
    expect(list).toContain('!guestPlatforms || guestPlatforms.includes(item.identifier)');
  });

  it('D-195 upstream’s composer, the public API, the MCP tool and autopost save nothing for a capped workspace', async () => {
    vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', OWNER);
    const file = '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
    const { PostsService } = await import(/* @vite-ignore */ file);
    const repository = { createOrUpdatePost: vi.fn(), getPostsByGroup: vi.fn() };
    const posts = new PostsService(repository, {}, {}, {}, {}, {}, {}, {}, {}, limits().service);
    expect(await said(() => posts.createPost('org_guest', { posts: [] }, 'WEB'))).toBe(COMPOSER_OFF);
    expect(repository.createOrUpdatePost).not.toHaveBeenCalled();
    // every one of those ways in creates posts through this one method
    const source = readFileSync(join(root, 'libraries/nestjs-libraries/src/database/prisma/posts/posts.service.ts'), 'utf8');
    const create = source.slice(source.indexOf('  async createPost('));
    expect(create.indexOf('this._workspaceLimits.mayUseOldComposer(orgId)')).toBeLessThan(create.indexOf('refusePostsOfSchedule('));
    expect(() => limits().service.mayUseOldComposer(OWNER)).not.toThrow();
  }, 180000);

  it('D-195 a signed-in person at / goes to Schedule', () => {
    expect(HOME_AFTER_SIGN_IN).toBe('/postonce/schedule');
    expect(readFileSync(join(root, 'apps/frontend/src/proxy.ts'), 'utf8')).toContain("!!process.env.IS_GENERAL ? HOME_AFTER_SIGN_IN : `/analytics`");
  });
});

describe('D-196 the public API, MCP and autopost are off for every workspace but the owner’s', () => {
  afterEach(() => vi.unstubAllEnvs());
  const env = { POSTONCE_OWNER_WORKSPACE_ID: OWNER };

  it('D-196 the public API answers 403 with a sentence before the request reaches any route', async () => {
    expect(publicApiOn('org_guest', env)).toBe(false);
    expect(publicApiOn(OWNER, env)).toBe(true);
    // with the owner's ID missing nobody is the owner
    expect(publicApiOn(OWNER, {})).toBe(false);
    vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', OWNER);
    const file = '@gitroom/backend/services/auth/public.auth.middleware';
    const { PublicAuthMiddleware } = await import(/* @vite-ignore */ file);
    const ask = async (organizationId: string) => {
      const middleware = new PublicAuthMiddleware({ getOrgByApiKey: async () => ({ id: organizationId }) }, {});
      const answer = { code: 0, body: null as unknown };
      const res = { status: (code: number) => ((answer.code = code), { json: (body: unknown) => (answer.body = body) }) };
      const next = vi.fn();
      await middleware.use({ headers: { authorization: 'Bearer key' } }, res, next);
      return { ...answer, passed: next.mock.calls.length === 1 };
    };
    expect(await ask('org_guest')).toEqual({ code: 403, body: { msg: PUBLIC_API_OFF }, passed: false });
    expect((await ask(OWNER)).passed).toBe(true);
  }, 180000);

  it('D-196 MCP finds no workspace for a guest’s key or app token', () => {
    const mcp = readFileSync(join(root, 'libraries/nestjs-libraries/src/chat/start.mcp.ts'), 'utf8');
    expect(mcp).toContain('organization && publicApiOn(organization.id, process.env)');
    // every MCP entry asks through that one function
    expect(mcp.match(/organizationService\.getOrgByApiKey\(/g)?.length ?? 0).toBeLessThanOrEqual(mcp.match(/resolveAnyAuth|getOrgByApiKey\(token\)/g)!.length);
  });

  it('D-196 autopost cannot be made or switched on, can be switched off, and the worker stops quietly', async () => {
    vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', OWNER);
    const { service } = limits();
    expect(() => service.mayUseAutopost('org_guest')).toThrow(AUTOPOST_OFF);
    expect(() => service.mayUseAutopost(OWNER)).not.toThrow();
    const file = '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
    const { AutopostService } = await import(/* @vite-ignore */ file);
    const repository = {
      createAutopost: vi.fn(async () => ({ id: 'a1', active: true })),
      changeActive: vi.fn(async () => ({ id: 'a1', active: false })),
      getAutopost: vi.fn(async () => ({ id: 'a1', active: true, organizationId: 'org_guest', url: 'https://example.com/feed' })),
    };
    const autopost = new AutopostService(repository, {}, {}, {}, {}, service);
    const loaded = vi.spyOn(autopost, 'loadXML');
    vi.spyOn(autopost, 'processCron').mockResolvedValue(undefined as never);
    expect(await said(() => autopost.createAutopost('org_guest', {}))).toBe(AUTOPOST_OFF);
    expect(await said(() => autopost.changeActive('org_guest', 'a1', true))).toBe(AUTOPOST_OFF);
    expect(await said(() => autopost.changeActive('org_guest', 'a1', false))).toBe('allowed');
    expect(repository.createAutopost).not.toHaveBeenCalled();
    await autopost.startAutopost('a1');
    expect(loaded).not.toHaveBeenCalled();
  }, 180000);
});

describe('D-196 a release without the owner’s workspace ID stops', () => {
  it('D-196 the release step refuses first, before it reads or changes the database', () => {
    const script = readFileSync(join(root, 'scripts/postonce-release-schema.sh'), 'utf8');
    const check = script.indexOf('if [ -z "${POSTONCE_OWNER_WORKSPACE_ID:-}" ]; then');
    expect(check).toBeGreaterThan(0);
    expect(script.slice(check, check + 320)).toMatch(/Release: REFUSED\.[^\n]*\n\s+exit 1\nfi/);
    expect(check).toBeLessThan(script.indexOf('migrate diff'));
  });
});

describe('D-195 a guest never types a post that cannot be saved', () => {
  it('D-195 every way into the calendar’s composer goes through one window, which sends a guest to Schedule before anything can be typed', () => {
    const composer = readFileSync(join(root, 'apps/frontend/src/components/new-launch/add.edit.modal.tsx'), 'utf8');
    const outer = composer.slice(composer.indexOf('export const AddEditModal: FC'), composer.indexOf('export const AddEditModalInner'));
    expect(outer).toContain('const guest = !!useUser()?.guestPlatforms;');
    expect(outer.indexOf('return <WrittenInSchedule />')).toBeGreaterThan(0);
    expect(outer.indexOf('return <WrittenInSchedule />')).toBeLessThan(outer.indexOf('<AddEditModalInner'));
    // the editor itself is only ever reached through that window
    expect(composer.match(/<AddEditModalInner /g)).toHaveLength(1);
    const panel = readFileSync(join(root, 'apps/frontend/src/components/postonce/schedule/written-in-schedule.tsx'), 'utf8');
    expect(panel).toContain("router.push('/postonce/schedule')");
  });
});
