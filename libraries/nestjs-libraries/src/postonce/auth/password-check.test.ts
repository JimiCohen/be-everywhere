import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { compareSync } from 'bcrypt';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { NO_ACCOUNT_HASH, passwordMatches } from './password-check';
import { RESET_EMAIL_HELD_BACK, RESET_EMAILS_PER_HOUR, resetEmailAllowed, resetEmailKey } from './reset-email-limit';
import { RESET_LINK_MINUTES } from './reset-link';

const SECRET = { JWT_SECRET: 'made-up-test-secret' };

// the cache's stand-in in tests has no counter; these give it one and take it away again
const cache = ioRedis as unknown as Record<string, unknown>;
const withCounter = (incr: unknown, expire: unknown) => {
  cache.incr = incr;
  cache.expire = expire;
};
const withoutCounter = () => {
  delete cache.incr;
  delete cache.expire;
};

describe('D-199 the time a sign-in takes does not tell who has an account', () => {
  it('D-199 the hash check runs once with an account and once without', () => {
    const compare = vi.fn(() => true);
    expect(passwordMatches(compare, 'a-password', '$2b$10$stored')).toBe(true);
    expect(compare).toHaveBeenLastCalledWith('a-password', '$2b$10$stored');
    // without an account the same work is done, and the answer is no even if the check says yes
    for (const none of [null, undefined, '']) expect(passwordMatches(compare, 'a-password', none)).toBe(false);
    expect(compare).toHaveBeenCalledTimes(4);
    expect(compare).toHaveBeenLastCalledWith('a-password', NO_ACCOUNT_HASH);
    expect(passwordMatches(() => false, 'a-password', '$2b$10$stored')).toBe(false);
  });

  it('D-199 the stand-in is a real hash of the cost upstream uses, so the work is the same', () => {
    expect(NO_ACCOUNT_HASH).toMatch(/^\$2b\$10\$[./A-Za-z0-9]{53}$/);
    // the real check accepts it as a hash and finds no match
    expect(compareSync('a-password', NO_ACCOUNT_HASH)).toBe(false);
  });

  describe('through the server', () => {
    let AuthService: any;
    let AuthChecker: any;
    beforeAll(async () => {
      // Loaded by name: upstream files are outside the strict PostOnce type check
      const file = '@gitroom/backend/services/auth/auth.service';
      const helpers = '@gitroom/helpers/auth/auth.service';
      ({ AuthService } = await import(/* @vite-ignore */ file));
      ({ AuthService: AuthChecker } = await import(/* @vite-ignore */ helpers));
    }, 120000);
    afterEach(() => {
      withoutCounter();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    const signIn = async (user: unknown) => {
      vi.stubEnv('JWT_SECRET', SECRET.JWT_SECRET);
      withCounter(async () => 1, async () => 1);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const compare = vi.spyOn(AuthChecker, 'comparePassword');
      const auth = new AuthService({ getUserByEmail: async () => user }, {}, {}, {}, {});
      const said = await auth
        .routeAuth('LOCAL', { provider: 'LOCAL', email: 'ada@example.test', password: 'a-wrong-password' }, 'ip', 'agent')
        .then(() => 'signed in', (e: Error) => e.message);
      return { said, compare };
    };

    it('D-199 a wrong password and an unknown address get the same answer after the same hash check', async () => {
      const known = await signIn({ id: 'u1', email: 'ada@example.test', password: AuthChecker.hashPassword('the-right-password'), activated: true });
      expect(known.said).toBe('Invalid user name or password');
      expect(known.compare).toHaveBeenCalledTimes(1);
      vi.restoreAllMocks();
      const unknown = await signIn(null);
      expect(unknown.said).toBe('Invalid user name or password');
      expect(unknown.compare).toHaveBeenCalledTimes(1);
      expect(unknown.compare).toHaveBeenCalledWith('a-wrong-password', NO_ACCOUNT_HASH);
    });
  });
});

describe('D-199 one address gets one reset email while a link works, whoever asks', () => {
  const counter = () => {
    const counts = new Map<string, number>();
    return {
      counts,
      incr: vi.fn(async (key: string) => { counts.set(key, (counts.get(key) || 0) + 1); return counts.get(key)!; }),
      expire: vi.fn(async (_key: string, _seconds: number) => 1),
    };
  };
  const at = (time: string) => new Date(`2027-01-15T${time}Z`);
  const quiet = () => undefined;

  it('D-199 the first passes, the rest of the link’s lifetime does not, and the next lifetime starts again: 3 an hour', async () => {
    const c = counter();
    const asked = [];
    for (const time of ['10:00:00', '10:00:01', '10:19:59', '10:20:00', '10:39:59', '10:40:00', '10:59:59', '11:00:00']) {
      asked.push(await resetEmailAllowed(c, 'ada@example.test', SECRET, at(time), quiet));
    }
    expect(asked).toEqual([true, false, false, true, false, true, false, true]);
    expect(asked.slice(0, 7).filter(Boolean)).toHaveLength(RESET_EMAILS_PER_HOUR);
    expect(RESET_EMAILS_PER_HOUR).toBe(3);
    // each count is forgotten after two lifetimes
    expect(c.expire).toHaveBeenCalledTimes(4);
    expect(c.expire.mock.calls[0][1]).toBe(RESET_LINK_MINUTES * 120);
  });

  it('D-199 a stranger asking in the owner’s name cannot keep the owner out: whenever the count says no, a sent link still works', async () => {
    const c = counter();
    // the stranger asks the moment each window opens; the owner asks at any minute of two hours
    let lastSent = -Infinity;
    for (let minute = 0; minute < 120; minute++) {
      const now = new Date(at('10:00:00').getTime() + minute * 60000);
      const stranger = await resetEmailAllowed(c, 'ada@example.test', SECRET, now, quiet);
      if (stranger) lastSent = now.getTime();
      const owner = await resetEmailAllowed(c, 'ada@example.test', SECRET, new Date(now.getTime() + 30000), quiet);
      expect(owner).toBe(false);
      // the owner has an email whose link has not run out
      expect(now.getTime() + 30000 - lastSent).toBeLessThan(RESET_LINK_MINUTES * 60000);
    }
  });

  it('D-199 the count is per address, in any spelling, and one address does not use up another’s', async () => {
    const c = counter();
    expect(await resetEmailAllowed(c, 'ada@example.test', SECRET, at('10:00:00'), quiet)).toBe(true);
    for (const spelling of ['Ada@Example.Test', ' ada@example.test ', 'ADA@example.test']) expect(await resetEmailAllowed(c, spelling, SECRET, at('10:05:00'), quiet)).toBe(false);
    expect(await resetEmailAllowed(c, 'bob@example.test', SECRET, at('10:05:00'), quiet)).toBe(true);
  });

  it('D-199 only a keyed hash of the address is stored, never the address', async () => {
    const c = counter();
    await resetEmailAllowed(c, 'ada@example.test', SECRET, at('10:00:00'), quiet);
    const [key] = [...c.counts.keys()];
    expect(key).toMatch(/^postonce:reset-emails:\d+:[A-Za-z0-9_-]{43}$/);
    expect(key).not.toMatch(/ada|example/i);
    // another server's secret gives another name, so names cannot be matched against a list of addresses
    expect(resetEmailKey('ada@example.test', { JWT_SECRET: 'another-secret' }, at('10:00:00'))).not.toBe(key);
    expect(resetEmailKey('ada@example.test', {}, at('10:00:00'))).toBeNull();
  });

  it('D-199 the first one held back leaves one fixed line without the address; the others leave none', async () => {
    const c = counter();
    const log = vi.fn((line: string) => line.length);
    for (let i = 0; i < 5; i++) await resetEmailAllowed(c, 'ada@example.test', SECRET, at('10:00:00'), log);
    expect(log.mock.calls).toEqual([[RESET_EMAIL_HELD_BACK]]);
    expect(RESET_EMAIL_HELD_BACK).not.toMatch(/@|ada|example/);
  });

  it('D-199 when the count cannot be kept, or never answers, nothing is allowed: the limit is never skipped', async () => {
    await expect(resetEmailAllowed({ incr: async () => { throw new Error('the cache is away'); }, expire: async () => 1 }, 'ada@example.test', SECRET, at('10:00:00'), quiet)).rejects.toThrow();
    await expect(resetEmailAllowed(counter(), 'ada@example.test', {}, at('10:00:00'), quiet)).rejects.toThrow();
    // the real cache queues commands while it is away and never answers
    const never = { incr: () => new Promise<number>(() => undefined), expire: async () => 1 };
    await expect(resetEmailAllowed(never, 'ada@example.test', SECRET, at('10:00:00'), quiet, 20)).rejects.toThrow('did not answer');
    const half = { incr: async () => 1, expire: () => new Promise<number>(() => undefined) };
    await expect(resetEmailAllowed(half, 'ada@example.test', SECRET, at('10:00:00'), quiet, 20)).rejects.toThrow('did not answer');
  });

  it('D-199 a site without a cache server still counts, in the stand-in', async () => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/nestjs-libraries/redis/redis.service';
    const { ioRedis: standIn } = await import(/* @vite-ignore */ file);
    const address = 'stand-in@example.test';
    expect(await resetEmailAllowed(standIn, address, SECRET, at('10:00:00'), quiet)).toBe(true);
    expect(await resetEmailAllowed(standIn, address, SECRET, at('10:00:00'), quiet)).toBe(false);
  });

  describe('through the server', () => {
    let AuthService: any;
    beforeAll(async () => {
      const file = '@gitroom/backend/services/auth/auth.service';
      ({ AuthService } = await import(/* @vite-ignore */ file));
    }, 120000);
    afterEach(() => {
      withoutCounter();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it('D-199 a second request while a link works sends nothing, and the log names nobody', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(at('10:01:00'));
      vi.stubEnv('JWT_SECRET', SECRET.JWT_SECRET);
      vi.stubEnv('FRONTEND_URL', 'https://site.test');
      const c = counter();
      withCounter(c.incr, c.expire);
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const sendEmailSync = vi.fn(async () => undefined);
      const auth = new AuthService({ getUserByEmail: async () => ({ id: 'u1', email: 'ada@example.test', providerName: 'LOCAL' }) }, {}, { sendEmailSync }, {}, {});
      for (let i = 0; i < 5; i++) await auth.forgot('Ada@Example.test');
      expect(sendEmailSync).toHaveBeenCalledTimes(1);
      expect(log.mock.calls).toEqual([[RESET_EMAIL_HELD_BACK]]);
      expect(error).not.toHaveBeenCalled();
      // once that link has run out, the next request sends again
      vi.setSystemTime(at('10:21:00'));
      await auth.forgot('ada@example.test');
      expect(sendEmailSync).toHaveBeenCalledTimes(2);
      // an address without an account is not counted at all
      await new AuthService({ getUserByEmail: async () => null }, {}, { sendEmailSync }, {}, {}).forgot('nobody@example.test');
      expect(c.counts.size).toBe(2);
    });
  });
});
