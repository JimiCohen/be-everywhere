import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = join(__dirname, '../../../../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const SITE = 'https://beeverywhere.org';

describe('D-174 another website cannot use a signed-in person’s session to change anything', () => {
  let AuthMiddleware: any;
  let AuthService: any;
  beforeAll(async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const [middleware, service] = ['@gitroom/backend/services/auth/auth.middleware', '@gitroom/helpers/auth/auth.service'];
    ({ AuthMiddleware } = await import(/* @vite-ignore */ middleware));
    ({ AuthService } = await import(/* @vite-ignore */ service));
  }, 120000);
  beforeEach(() => {
    vi.stubEnv('FRONTEND_URL', SITE);
    vi.stubEnv('MAIN_URL', '');
    vi.spyOn(AuthService, 'verifyJWT').mockReturnValue({ id: 'u1' });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const send = async (method: string, headers: Record<string, string>, cookies: Record<string, string> = { auth: 'session' }) => {
    const seen = { status: 0, body: undefined as unknown, asked: false, next: false, cookies: 0 };
    const res = {
      cookie: () => (seen.cookies++, res),
      header: () => res,
      status: (code: number) => ((seen.status = code), res),
      json: (body: unknown) => ((seen.body = body), res),
      send: () => res,
    };
    const org = { id: 'org1', apiKey: 'k', users: [{ disabled: false }] };
    const middleware = new AuthMiddleware(
      { getOrgsByUserId: async () => [org] },
      { getUserById: async () => ((seen.asked = true), { id: 'u1', activated: true }) }
    );
    await middleware.use({ method, headers, cookies } as never, res as never, () => void (seen.next = true));
    return seen;
  };

  it.each([
    ['a form on another website', { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' }],
    ['the same in a browser without Sec-Fetch-Site', { origin: 'https://evil.test' }],
    ['a page that hides where it is', { origin: 'null', 'sec-fetch-site': 'cross-site' }],
    ['another site under our own domain', { origin: 'https://old.beeverywhere.org', 'sec-fetch-site': 'same-site' }],
    ['a name that only starts like ours', { origin: `${SITE}.evil.test` }],
    ['a request that does not say where it comes from', {}],
  ])('D-174: %s is refused before anything is looked up', async (_, headers) => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const seen = await send(method, headers as unknown as Record<string, string>);
      expect(seen).toMatchObject({ status: 403, next: false, asked: false });
      expect(seen.body).toEqual({ message: expect.stringMatching(/open Be Everywhere/i) });
      // nor can it sign the person out
      expect(seen.cookies).toBe(0);
    }
  });

  it('D-174: our own pages go through, also where the browser sends only one of the two headers', async () => {
    for (const headers of [{ origin: SITE, 'sec-fetch-site': 'same-origin' }, { origin: SITE }, { 'sec-fetch-site': 'same-origin' }]) {
      expect(await send('POST', headers as Record<string, string>)).toMatchObject({ status: 0, next: true });
    }
  });

  it('D-174: the app on an address of its own next to the server goes through', async () => {
    vi.stubEnv('MAIN_URL', 'https://app.beeverywhere.org');
    expect(await send('DELETE', { origin: 'https://app.beeverywhere.org', 'sec-fetch-site': 'same-site' })).toMatchObject({ next: true });
  });

  it('D-174: reading is not affected, nor a client that sends its session in a header, which no other website can', async () => {
    expect(await send('GET', { 'sec-fetch-site': 'cross-site' })).toMatchObject({ next: true });
    expect(await send('POST', { auth: 'session' }, {})).toMatchObject({ next: true });
  });

  it('D-174: a phone app that keeps the cookie next to its header goes through; a page that says it is elsewhere does not', async () => {
    // no browser leaves out both of the other headers, and none adds this one for a form
    expect(await send('DELETE', { auth: 'session' })).toMatchObject({ next: true });
    expect(await send('DELETE', { auth: 'session', origin: 'https://evil.test' })).toMatchObject({ status: 403, next: false });
  });

  it('D-174: every route that removes, cancels or changes something for a signed-in person is behind this one check', () => {
    const module = read('apps/backend/src/api/api.module.ts');
    expect(module).toContain('consumer.apply(AuthMiddleware).forRoutes(...authenticatedController)');
    const guarded = module.slice(module.indexOf('const authenticatedController = ['), module.indexOf('@Module('));
    for (const name of ['UsersController', 'SettingsController', 'IntegrationsController', 'PostsController', 'MediaController', 'BillingController', 'PostOnceController', 'PostOnceScheduleController']) {
      expect(guarded).toContain(`  ${name},`);
    }
    // and none of them changes anything on a plain visit, which this check lets through
    for (const [file, route] of [
      ['users', "@Post('/delete-account')"],
      ['integrations', "@Delete('/')"],
      ['posts', "@Delete('/:group')"],
      ['postonce-schedule', "@Post('/:id/cancel')"],
    ]) {
      expect(read(`apps/backend/src/api/routes/${file}.controller.ts`)).toContain(route);
    }
  });
});
