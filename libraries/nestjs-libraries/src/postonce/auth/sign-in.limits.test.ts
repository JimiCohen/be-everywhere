import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { ForgotReturnPasswordDto } from '@gitroom/nestjs-libraries/dtos/auth/forgot-return.password.dto';
import { clientAddress, NEW_PASSWORD_MIN_LENGTH, SIGN_IN_LIMITS, TOO_MANY_ATTEMPTS } from './sign-in.limits';
import { SignInThrottlerGuard } from './sign-in.throttle';
import { noteFailedSignIn } from './failed-sign-ins';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

const root = join(__dirname, '../../../../..');
const FLY = { POSTONCE_CLIENT_ADDRESS_HEADER: 'fly-client-ip' };

describe('D-191 the address a sign-in limit counts is the visitor’s own', () => {
  it('D-191 never reads X-Forwarded-For, which a visitor can write', () => {
    expect(clientAddress({ 'x-forwarded-for': '1.1.1.1' }, '10.0.0.9', {})).toBe('10.0.0.9');
    expect(clientAddress({ 'x-forwarded-for': '1.1.1.1', 'fly-client-ip': '203.0.113.7' }, '127.0.0.1', FLY)).toBe('203.0.113.7');
  });

  it('D-191 reads the header the host’s proxy sets, when one is named', () => {
    expect(clientAddress({ 'fly-client-ip': ' 203.0.113.7 ' }, '127.0.0.1', FLY)).toBe('203.0.113.7');
  });

  it('D-191 takes the last value when the header arrives twice, since the proxy writes last', () => {
    expect(clientAddress({ 'fly-client-ip': '9.9.9.9, 203.0.113.7' }, '127.0.0.1', FLY)).toBe('203.0.113.7');
    expect(clientAddress({ 'fly-client-ip': ['9.9.9.9', '203.0.113.7'] }, '127.0.0.1', FLY)).toBe('203.0.113.7');
  });

  it('D-191 falls back to the connection’s address, never to nothing', () => {
    expect(clientAddress({}, '127.0.0.1', FLY)).toBe('127.0.0.1');
    expect(clientAddress({ 'fly-client-ip': ' ' }, undefined, FLY)).toBe('unknown');
    // a header named in the settings is not trusted when the settings name none
    expect(clientAddress({ 'fly-client-ip': '203.0.113.7' }, '10.0.0.9', {})).toBe('10.0.0.9');
  });

  it('D-191 with the header missing the limit falls on one shared allowance and is never skipped', () => {
    expect(clientAddress({}, '127.0.0.1', FLY)).toBe(clientAddress({ 'x-forwarded-for': '8.8.8.8' }, '127.0.0.1', FLY));
    expect(clientAddress({}, undefined, {})).toBe('unknown');
  });

  it('D-191 one IPv6 network of 64 bits is one visitor, however its addresses are written', () => {
    const a = clientAddress({ 'fly-client-ip': '2001:db8:1:2:aaaa:bbbb:cccc:dddd' }, '127.0.0.1', FLY);
    expect(a).toBe('2001:db8:1:2::/64');
    expect(clientAddress({ 'fly-client-ip': '2001:0DB8:0001:0002::1' }, '127.0.0.1', FLY)).toBe(a);
    expect(clientAddress({ 'fly-client-ip': '2001:db8:1:3::1' }, '127.0.0.1', FLY)).not.toBe(a);
    expect(clientAddress({ 'fly-client-ip': '2001:db8::1' }, '127.0.0.1', FLY)).toBe('2001:db8:0:0::/64');
    expect(clientAddress({}, '::ffff:203.0.113.7', {})).toBe('203.0.113.7');
  });

  it('D-191 the guard counts by that address and by nothing a visitor chooses', async () => {
    vi.stubEnv('POSTONCE_CLIENT_ADDRESS_HEADER', 'fly-client-ip');
    const guard = Object.create(SignInThrottlerGuard.prototype);
    const req = { headers: { 'x-forwarded-for': '1.1.1.1', 'fly-client-ip': '203.0.113.7' }, socket: { remoteAddress: '127.0.0.1' }, ip: '1.1.1.1', body: { email: 'owner@example.com' } };
    expect(await guard.getTracker(req)).toBe('203.0.113.7');
    vi.unstubAllEnvs();
  });

  it('D-191 live names Fly’s header', () => {
    expect(readFileSync(join(root, 'fly.toml'), 'utf8')).toMatch(/^\s*POSTONCE_CLIENT_ADDRESS_HEADER = "fly-client-ip"$/m);
  });
});

describe('D-191 register, login, forgot password and resend activation are limited', () => {
  let AuthController: any;
  beforeAll(async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/backend/api/routes/auth.controller';
    ({ AuthController } = await import(/* @vite-ignore */ file));
  }, 120000);

  const routes: [string, keyof typeof SIGN_IN_LIMITS][] = [
    ['register', 'register'],
    ['login', 'login'],
    ['forgot', 'forgot'],
    ['forgotReturn', 'forgotReturn'],
    ['resendActivation', 'resendActivation'],
  ];

  it.each(routes)('D-191 %s carries the sign-in guard and its own limit', (method, name) => {
    const handler = AuthController.prototype[method];
    expect(Reflect.getMetadata('__guards__', handler)).toContain(SignInThrottlerGuard);
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(SIGN_IN_LIMITS[name].limit);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(SIGN_IN_LIMITS[name].ttl);
  });

  it('D-191 every limit is a small whole number over at most an hour', () => {
    for (const { limit, ttl } of Object.values(SIGN_IN_LIMITS)) {
      expect(Number.isInteger(limit) && limit > 0 && limit <= 30).toBe(true);
      expect(ttl > 0 && ttl <= 3600000).toBe(true);
    }
  });
});

describe('D-191 a new password has at least 8 characters, an old one still signs in', () => {
  const errors = async (cls: any, body: object) => (await validate(plainToInstance(cls, body) as object)).map((e) => e.property);

  it('D-191 the minimum is 8', () => expect(NEW_PASSWORD_MIN_LENGTH).toBe(8));

  it('D-191 sign-up refuses 7 characters and takes 8', async () => {
    const body = { provider: 'LOCAL', email: 'new@example.com', company: 'Acme' };
    expect(await errors(CreateOrgUserDto, { ...body, password: '1234567' })).toContain('password');
    expect(await errors(CreateOrgUserDto, { ...body, password: '12345678' })).toEqual([]);
  });

  it('D-191 a reset refuses 7 characters and takes 8', async () => {
    const body = { token: 'a-token', repeatPassword: '' };
    expect(await errors(ForgotReturnPasswordDto, { ...body, password: '1234567', repeatPassword: '1234567' })).toContain('password');
    expect(await errors(ForgotReturnPasswordDto, { ...body, password: '12345678', repeatPassword: '12345678' })).toEqual([]);
  });

  it('D-191 signing in still takes a short password set before the change', async () => {
    expect(await errors(LoginUserDto, { provider: 'LOCAL', email: 'old@example.com', password: 'abc' })).toEqual([]);
  });
});

describe('D-191 a stranger cannot learn from the answers whether an address has an account', () => {
  let AuthService: any;
  beforeAll(async () => {
    const file = '@gitroom/backend/services/auth/auth.service';
    ({ AuthService } = await import(/* @vite-ignore */ file));
  }, 120000);

  const service = (user: unknown) => {
    const email = { sendEmailSync: vi.fn(async () => undefined), hasProvider: () => false };
    const users = { getUserByEmail: vi.fn(async () => user) };
    const orgs = { ownsSuspendedWorkspace: vi.fn(async () => false), getCount: vi.fn(async () => 1), createOrgAndUser: vi.fn() };
    return { auth: new AuthService(users, orgs, email, {}, { lead: vi.fn() }, {}), email, orgs };
  };

  it('D-191 resend activation answers the same for an unknown, an active and a waiting address', async () => {
    vi.stubEnv('JWT_SECRET', 'a-test-secret');
    const unknown = service(null);
    const active = service({ id: 'u1', email: 'a@example.com', activated: true });
    const waiting = service({ id: 'u2', email: 'w@example.com', activated: false });
    const answers = await Promise.all([unknown, active, waiting].map((s) => s.auth.resendActivationEmail('x@example.com')));
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[1]).toEqual(answers[2]);
    expect(unknown.email.sendEmailSync).not.toHaveBeenCalled();
    expect(active.email.sendEmailSync).not.toHaveBeenCalled();
    expect(waiting.email.sendEmailSync).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
  });

  it('D-191 while sign-up is closed, register says so for a known and an unknown address alike', async () => {
    vi.stubEnv('DISABLE_REGISTRATION', 'true');
    const body = (email: string) => plainToInstance(CreateOrgUserDto, { provider: 'LOCAL', email, password: '12345678', company: 'Acme' });
    const known = service({ id: 'u1', email: 'a@example.com', activated: true });
    const unknown = service(null);
    await expect(known.auth.routeAuth('LOCAL', body('a@example.com'), '203.0.113.7', 'agent')).rejects.toThrow('Registration is disabled');
    await expect(unknown.auth.routeAuth('LOCAL', body('b@example.com'), '203.0.113.7', 'agent')).rejects.toThrow('Registration is disabled');
    expect(known.orgs.createOrgAndUser).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('D-191 a wrong password and an unknown address get the same words', async () => {
    // the test Redis has no counter: give it one for this test
    const redis = ioRedis as unknown as Record<string, unknown>;
    const incr = vi.fn(async () => 1);
    Object.assign(redis, { incr, expire: vi.fn(async () => 1) });
    const body = plainToInstance(LoginUserDto, { provider: 'LOCAL', email: 'a@example.com', password: 'wrong-password' });
    const known = service({ id: 'u1', email: 'a@example.com', activated: true, password: 'not-a-hash' });
    const unknown = service(null);
    const said = async (s: ReturnType<typeof service>) => s.auth.routeAuth('LOCAL', body, '203.0.113.7', 'agent').catch((e: Error) => e.message);
    expect(await said(known)).toBe(await said(unknown));
    // each failure is counted, so many addresses guessing at one account show in the log
    expect(incr).toHaveBeenCalledTimes(2);
    delete redis.incr;
    delete redis.expire;
  });
});

describe('D-191 failed sign-ins are counted per hour in the log, without naming anyone', () => {
  const counter = () => {
    let n = 0;
    return { incr: vi.fn(async () => ++n), expire: vi.fn(async () => 1) };
  };

  it('D-191 writes the first of the hour and every tenth, with the count and the hour only', async () => {
    const lines: string[] = [];
    const c = counter();
    const now = new Date('2026-12-28T15:42:10Z');
    for (let i = 0; i < 20; i++) await noteFailedSignIn(c, (line) => lines.push(line), now);
    expect(lines).toEqual([
      'PostOnce sign-in: 1 failed sign-ins in the hour from 2026-12-28T15:00 UTC',
      'PostOnce sign-in: 10 failed sign-ins in the hour from 2026-12-28T15:00 UTC',
      'PostOnce sign-in: 20 failed sign-ins in the hour from 2026-12-28T15:00 UTC',
    ]);
    expect(c.incr).toHaveBeenCalledWith('postonce:failed-sign-ins:2026-12-28T15');
    expect(c.expire).toHaveBeenCalledTimes(1);
  });

  it('D-191 a counter that fails never fails the sign-in', async () => {
    const broken = { incr: async () => Promise.reject(new Error('redis is away')), expire: async () => 1 };
    expect(await noteFailedSignIn(broken, () => undefined)).toBe(0);
  });
});

describe('D-191 the pages say so when the limit is reached', () => {
  it.each(['login.tsx', 'register.tsx'])('D-191 %s shows the sentence on a 429 and never a success', (file) => {
    const source = readFileSync(join(root, 'apps/frontend/src/components/auth', file), 'utf8');
    expect(source).toMatch(/status === 429[\s\S]{0,120}TOO_MANY_ATTEMPTS/);
  });

  it('D-191 forgot password stops before it says an email was sent', async () => {
    // D-198: one decision for the limit, a fault and no connection; the page says "sent" only past it
    const file = '@gitroom/frontend/components/postonce/auth/reset-sent';
    const { afterResetRequest } = await import(/* @vite-ignore */ file);
    expect(afterResetRequest(429)).toEqual({ sent: false, error: TOO_MANY_ATTEMPTS });
    const source = readFileSync(join(root, 'apps/frontend/src/components/auth/forgot.tsx'), 'utf8');
    const decided = source.indexOf('const result = afterResetRequest(status);');
    expect(decided).toBeGreaterThan(0);
    expect(decided).toBeLessThan(source.indexOf('setState(true)'));
    expect(source.slice(decided, source.indexOf('setState(true)'))).toMatch(/if \(!result\.sent\) \{[\s\S]*message: result\.error[\s\S]*return;/);
  });
});
