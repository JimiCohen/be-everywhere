import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { invitationPasses, invitationsOn, isInvited, normaliseAddress } from './invitations';
import { invitationCode, invitationCodeMatches, invitationLinks, printInvitationLinks } from './invitation-link';

// D-197: an invitation only passes while the site can send email
const MAIL = { EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'made-up', EMAIL_FROM_ADDRESS: 'hello@example.test', EMAIL_FROM_NAME: 'Test' };
const mailOn = () => Object.entries(MAIL).forEach(([key, value]) => vi.stubEnv(key, value));

const SECRET = { JWT_SECRET: 'a-test-secret' };

const CLOSED = 'Registration is disabled';

const root = join(__dirname, '../../../../..');
const LIST = { DISABLE_REGISTRATION: 'true', POSTONCE_INVITED_EMAILS: ' Ada@Example.com , grace@example.org' };

describe('D-192 the invitation list is shut and empty by default', () => {
  it('D-192 with no list nobody is invited', () => {
    expect(invitationsOn({})).toBe(false);
    expect(invitationsOn({ POSTONCE_INVITED_EMAILS: ' , ' })).toBe(false);
    expect(isInvited('ada@example.com', {})).toBe(false);
    expect(isInvited('', { POSTONCE_INVITED_EMAILS: '' })).toBe(false);
    expect(isInvited(undefined, LIST)).toBe(false);
  });

  it('D-192 an address is compared in its normalised form', () => {
    expect(normaliseAddress('  Ada@Example.COM ')).toBe('ada@example.com');
    expect(isInvited('ADA@example.com', LIST)).toBe(true);
    expect(isInvited(' grace@example.org ', LIST)).toBe(true);
  });

  it('D-192 only the invited address itself, not a variant of it or a neighbour', () => {
    // plus-addresses and dots are other addresses, decided on purpose: one invitation is one account
    expect(isInvited('ada+two@example.com', LIST)).toBe(false);
    expect(isInvited('a.da@example.com', LIST)).toBe(false);
    expect(isInvited('ada@example.com', { POSTONCE_INVITED_EMAILS: 'ada+work@example.com' })).toBe(false);
    expect(isInvited('ada+work@example.com', { POSTONCE_INVITED_EMAILS: 'ada+work@example.com' })).toBe(true);
    expect(isInvited('ada@example.com.evil.test', LIST)).toBe(false);
    expect(isInvited('xada@example.com', LIST)).toBe(false);
    // letters that only look the same are another address: sign-up would store them as another account
    expect(isInvited('ａda@example.com', LIST)).toBe(false);
    expect(isInvited('ⓐda@example.com', LIST)).toBe(false);
    // an entry that is not an address invites nobody
    expect(isInvited('example.com', { POSTONCE_INVITED_EMAILS: 'example.com' })).toBe(false);
  });

  it('D-192 being on the list opens nothing while nginx’s lock is shut', () => {
    expect(invitationPasses('ada@example.com', true, LIST)).toBe(false);
    expect(invitationPasses('ada@example.com', true, { ...LIST, ...MAIL, POSTONCE_OPEN_REGISTRATION: 'false' })).toBe(false);
    expect(invitationPasses('ada@example.com', true, { ...LIST, ...MAIL, POSTONCE_OPEN_REGISTRATION: 'true' })).toBe(true);
  });

  it('D-192 an address a provider has not verified is not an invitation', () => {
    expect(invitationPasses('ada@example.com', false, { ...LIST, ...MAIL, POSTONCE_OPEN_REGISTRATION: 'true' })).toBe(false);
  });

  it('D-192 the list is a secret: no file of the project names the setting with a value', () => {
    for (const file of ['fly.toml', 'fly.db.toml', 'Dockerfile.dev', 'var/docker/nginx.conf']) {
      expect(readFileSync(join(root, file), 'utf8'), file).not.toMatch(/POSTONCE_INVITED_EMAILS\s*=/);
    }
  });

  it('D-192 live sets no list, and the two locks stay as they were', () => {
    const fly = readFileSync(join(root, 'fly.toml'), 'utf8');
    expect(fly).not.toMatch(/POSTONCE_INVITED_EMAILS\s*=/);
    expect(fly).toMatch(/^\s*DISABLE_REGISTRATION = "true"$/m);
    expect(fly).toContain('[ "$POSTONCE_OPEN_REGISTRATION" = "true" ] ||');
  });
});

describe('D-192 every way of signing up obeys the same lock', () => {
  let AuthService: any;
  beforeAll(async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/backend/services/auth/auth.service';
    ({ AuthService } = await import(/* @vite-ignore */ file));
  }, 120000);
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'a-test-secret');
    vi.stubEnv('DISABLE_REGISTRATION', 'true');
    vi.spyOn(ioRedis, 'get').mockResolvedValue('provider-token' as never);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const service = (existing: unknown, providerEmail = 'ada@example.com', emailVerified: boolean | null = true, taken = false, organizations = 1) => {
    const created = { id: 'o1', users: [{ user: { id: 'u-new', email: providerEmail, activated: true } }] };
    const orgs = { ownsSuspendedWorkspace: vi.fn(async () => false), getCount: vi.fn(async () => organizations), createOrgAndUser: vi.fn(async () => created) };
    const users = { getUserByEmail: vi.fn(async () => existing), getUserByProvider: vi.fn(async () => null), addressHasAccount: vi.fn(async () => taken) };
    const providers = { getProvider: () => ({ getUser: async () => ({ id: 'p1', email: providerEmail, emailVerified }) }) };
    const auth = new AuthService(users, orgs, { sendEmailSync: vi.fn(async () => undefined), hasProvider: () => false }, providers, { lead: vi.fn(async () => undefined) }, {});
    return { auth, orgs };
  };
  const local = (email: string, invite?: string | null) => plainToInstance(CreateOrgUserDto, { provider: 'LOCAL', email, password: '12345678', company: 'Acme', ...(invite ? { invite } : {}) });
  // the code of the link the owner's command prints for this address
  const linkOf = (address: string) => invitationCode(address, { ...LIST, ...SECRET })!;
  const social = (provider: string) => plainToInstance(CreateOrgUserDto, { provider, providerToken: 'stored-id', company: 'Acme' });
  const said = (run: Promise<unknown>) => run.then(() => 'signed up', (e: Error) => e.message);

  it('D-192 with no list, sign-up by email stays closed', async () => {
    const s = service(null);
    expect(await said(s.auth.routeAuth('LOCAL', local('ada@example.com'), 'ip', 'agent'))).toBe('Registration is disabled');
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('D-196 an invited address signs up by email with the code of its own link, written in any case', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null);
    expect(await said(s.auth.routeAuth('LOCAL', local('Ada@Example.com', linkOf('ada@example.com')), 'ip', 'agent'))).toBe('signed up');
    expect(s.orgs.createOrgAndUser).toHaveBeenCalledTimes(1);
  });

  it('D-192 an address that is not invited and one that already has an account get the words of closed sign-up', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const stranger = service(null);
    const member = service({ id: 'u1', email: 'ada@example.com', activated: true }, 'ada@example.com', true, true);
    expect(await said(stranger.auth.routeAuth('LOCAL', local('mallory@example.com'), 'ip', 'agent'))).toBe(CLOSED);
    // D-196: the link is used up once the account exists
    expect(await said(member.auth.routeAuth('LOCAL', local('ada@example.com', linkOf('ada@example.com')), 'ip', 'agent'))).toBe(CLOSED);
    expect(stranger.orgs.createOrgAndUser).not.toHaveBeenCalled();
    expect(member.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it.each(['GENERIC', 'GITHUB', 'GOOGLE', 'APPLE'])('D-192 %s sign-in creates no account for an address that is not invited', async (provider) => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null, 'mallory@example.com');
    expect(await said(s.auth.routeAuth(provider, social(provider), 'ip', 'agent'))).toBe(CLOSED);
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it.each(['GENERIC', 'GITHUB', 'GOOGLE', 'APPLE', 'FARCASTER', 'WALLET'])('D-192 %s sign-in creates no account while there is no list', async (provider) => {
    const s = service(null, 'ada@example.com');
    expect(await said(s.auth.routeAuth(provider, social(provider), 'ip', 'agent'))).toBe('Registration is disabled');
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('D-192 a sign-in that gives no address is never invited', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null, '');
    expect(await said(s.auth.routeAuth('WALLET', social('WALLET'), 'ip', 'agent'))).toBe(CLOSED);
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('D-192 an invited address signs up through a social sign-in', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null, 'Grace@Example.org');
    expect(await said(s.auth.routeAuth('GITHUB', social('GITHUB'), 'ip', 'agent'))).toBe('signed up');
  });

  it('D-196 typing an invited address is not enough: without the code, with a wrong one or with another address’s, nothing is created', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null);
    const other = LIST.POSTONCE_INVITED_EMAILS.split(',').map((a) => a.trim().toLowerCase()).find((a) => a && a !== 'ada@example.com')!;
    for (const code of [null, 'x'.repeat(43), linkOf(other), linkOf('ada@example.com').slice(0, -1)]) {
      expect(await said(s.auth.routeAuth('LOCAL', local('ada@example.com', code), 'ip', 'agent'))).toBe(CLOSED);
    }
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('D-196 a link dies when its address is taken off the list', async () => {
    const code = linkOf('ada@example.com');
    vi.stubEnv('POSTONCE_INVITED_EMAILS', 'someone-else@example.com');
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null);
    expect(await said(s.auth.routeAuth('LOCAL', local('ada@example.com', code), 'ip', 'agent'))).toBe(CLOSED);
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('D-196 one invited address is one account: with an account under any way of signing in, a provider creates no second one', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null, 'ada@example.com', true, true);
    expect(await said(s.auth.routeAuth('GOOGLE', social('GOOGLE'), 'ip', 'agent'))).toBe(CLOSED);
    expect(await said(s.auth.routeAuth('GITHUB', social('GITHUB'), 'ip', 'agent'))).toBe(CLOSED);
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it.each([false, null])('D-192 an invited address a provider reports as verified=%s creates no account', async (verified) => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    const s = service(null, 'ada@example.com', verified);
    expect(await said(s.auth.routeAuth('GITHUB', social('GITHUB'), 'ip', 'agent'))).toBe(CLOSED);
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('D-192 an invited address signs nobody up while nginx’s lock is shut, by email or by a provider', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', '');
    const s = service(null);
    expect(await said(s.auth.routeAuth('LOCAL', local('ada@example.com'), 'ip', 'agent'))).toBe(CLOSED);
    expect(await said(s.auth.routeAuth('GOOGLE', social('GOOGLE'), 'ip', 'agent'))).toBe(CLOSED);
    expect(s.orgs.createOrgAndUser).not.toHaveBeenCalled();
  });

  it('D-192 an account that exists still signs in after its address leaves the list', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', '');
    const helpers = '@gitroom/helpers/auth/auth.service';
    const { AuthService: Checker } = await import(/* @vite-ignore */ helpers);
    vi.spyOn(Checker, 'comparePassword').mockReturnValue(true);
    const s = service({ id: 'u1', email: 'ada@example.com', activated: true, password: 'hash' });
    const { LoginUserDto } = await import('@gitroom/nestjs-libraries/dtos/auth/login.user.dto');
    const body = plainToInstance(LoginUserDto, { provider: 'LOCAL', email: 'ada@example.com', password: 'her-password' });
    expect(await said(s.auth.routeAuth('LOCAL', body, 'ip', 'agent'))).toBe('signed up');
  });

  it('D-192 the pages are told sign-up is closed, list or no list', async () => {
    vi.stubEnv('POSTONCE_INVITED_EMAILS', LIST.POSTONCE_INVITED_EMAILS);
    vi.stubEnv('POSTONCE_OPEN_REGISTRATION', 'true');
    mailOn();
    expect(await service(null).auth.canRegister('LOCAL')).toBe(false);
  });

  it('D-192 where sign-up was never disabled, nothing changes', async () => {
    vi.stubEnv('DISABLE_REGISTRATION', '');
    const s = service(null);
    expect(await said(s.auth.routeAuth('LOCAL', local('anyone@example.com'), 'ip', 'agent'))).toBe('signed up');
  });
});

describe('D-194 the owner of a suspended workspace makes no second account', () => {
  it('D-194 their address is refused under any way of signing in, also where sign-up is open to everyone', async () => {
    vi.stubEnv('DISABLE_REGISTRATION', 'false');
    const orgs = { ownsSuspendedWorkspace: vi.fn(async () => true), getCount: vi.fn(async () => 1), createOrgAndUser: vi.fn() };
    const file = '@gitroom/backend/services/auth/auth.service';
    const { AuthService } = await import(/* @vite-ignore */ file);
    const auth = new AuthService({}, orgs, {}, {}, {});
    expect(await auth.canRegister('LOCAL', 'Ada@Example.com')).toBe(false);
    expect(await auth.canRegister('GOOGLE', 'ada@example.com', true)).toBe(false);
    expect(orgs.ownsSuspendedWorkspace).toHaveBeenCalledWith('ada@example.com');
    vi.unstubAllEnvs();
  });
});

describe('D-196 the personal invitation link', () => {
  const env = { ...LIST, ...SECRET, FRONTEND_URL: 'https://example.org/' };

  it('D-196 the code belongs to one address, in its normalised form, and to this server’s secret', () => {
    const code = invitationCode('ada@example.com', env)!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(invitationCode(' Ada@Example.com ', env)).toBe(code);
    expect(invitationCode('ada+x@example.com', env)).not.toBe(code);
    expect(invitationCode('ada@example.com', { ...env, JWT_SECRET: 'another-secret' })).not.toBe(code);
    // it is not the secret's own signature of anything else: the key is derived for this purpose only
    expect(invitationCode('ada@example.com', { ...env, JWT_SECRET: undefined })).toBeNull();
  });

  it('D-196 it matches only its own address, only while listed, and never a value that is not a string', () => {
    const code = invitationCode('ada@example.com', env)!;
    expect(invitationCodeMatches('ada@example.com', code, env)).toBe(true);
    expect(invitationCodeMatches('ADA@example.com', code, env)).toBe(true);
    expect(invitationCodeMatches('mallory@example.com', code, env)).toBe(false);
    expect(invitationCodeMatches('ada@example.com', code, { ...env, POSTONCE_INVITED_EMAILS: '' })).toBe(false);
    expect(invitationCodeMatches('ada@example.com', code + 'A', env)).toBe(false);
    for (const wrong of [undefined, null, '', 0, true, [code], { code }]) expect(invitationCodeMatches('ada@example.com', wrong, env)).toBe(false);
    expect(invitationCodeMatches('ada@example.com', 'anything', { ...env, JWT_SECRET: '' })).toBe(false);
  });

  it('D-196 the comparison is constant-time', () => {
    const source = readFileSync(join(__dirname, 'invitation-link.ts'), 'utf8');
    expect(source).toContain('timingSafeEqual(mine, theirs)');
    expect(source).not.toMatch(/expected === code|code === expected/);
  });

  it('D-196 the code travels after "#", which no server, log or Referer ever sees, and the page takes it out of the address bar', () => {
    const [first] = invitationLinks(env);
    expect(first.link).toBe(`https://example.org/auth#invite=${invitationCode(first.address, env)}`);
    expect(first.link.split('#')[0]).toBe('https://example.org/auth');
    const page = readFileSync(join(root, 'apps/frontend/src/components/postonce/auth/invitation-code.tsx'), 'utf8');
    expect(page).toContain("window.history.replaceState(null, '', window.location.pathname + window.location.search)");
    expect(page).toContain('sessionStorage');
    // and nginx writes the path without what follows "?", should a link ever be mistyped that way
    expect(readFileSync(join(root, 'var/docker/nginx.conf'), 'utf8')).toMatch(/log_format\s+postonce '[^']*"\$request_method \$postonce_logged_uri"/);
  });

  it('D-196 the command prints a link per listed address on the operator’s screen and says when they are not usable yet', () => {
    const lines: string[] = [];
    printInvitationLinks(env, (line) => lines.push(line));
    expect(lines.filter((line) => line.includes('#invite='))).toHaveLength(invitationLinks(env).length);
    expect(lines.at(-1)).toContain('Not usable yet');
    const none: string[] = [];
    printInvitationLinks({ ...SECRET }, (line) => none.push(line));
    expect(none).toEqual(['No invitation links: POSTONCE_INVITED_EMAILS holds no address, or the server has no secret.']);
    const task = readFileSync(join(root, 'apps/commands/src/tasks/invitation.links.ts'), 'utf8');
    expect(task).toContain("command: 'postonce:invitation-links'");
    expect(readFileSync(join(root, 'apps/commands/src/command.module.ts'), 'utf8')).toContain('    InvitationLinks,');
  });
});
