/**
 * Limits on the routes a stranger can call before signing in (D-191).
 * Counted per visitor address and per route, so one visitor's attempts never use up another's:
 * an attacker cannot lock the owner out of their own account.
 */
export const SIGN_IN_LIMITS = {
  register: { limit: 5, ttl: 3600000 },
  login: { limit: 20, ttl: 900000 },
  forgot: { limit: 5, ttl: 3600000 },
  forgotReturn: { limit: 10, ttl: 3600000 },
  resendActivation: { limit: 5, ttl: 3600000 },
} as const;

/** For a password set from now on. Signing in keeps the old minimum, so nobody is locked out. */
export const NEW_PASSWORD_MIN_LENGTH = 8;

export const TOO_MANY_ATTEMPTS = 'Too many attempts from this address. Wait a few minutes and try again.';

type Headers = Record<string, string | string[] | undefined>;

/**
 * The visitor's address. Read only from the header the host's own proxy writes
 * (POSTONCE_CLIENT_ADDRESS_HEADER, "fly-client-ip" on Fly), else from the connection.
 * X-Forwarded-For is never read: a visitor can send any value in it.
 */
export const clientAddress = (headers: Headers | undefined, socketAddress: string | undefined, env: Record<string, string | undefined>): string => {
  const name = env.POSTONCE_CLIENT_ADDRESS_HEADER?.trim().toLowerCase();
  const sent = name ? headers?.[name] : undefined;
  // the proxy writes last, so the last value is its own
  const last = (Array.isArray(sent) ? sent.join(',') : sent || '').split(',').pop()!.trim();
  return visitorKey(last || socketAddress?.trim() || '');
};

/**
 * One IPv6 visitor holds a whole /64, so the limit counts by that prefix; an IPv4 address counts as itself.
 * With no address at all every such request shares one allowance: the limit is never skipped.
 */
const visitorKey = (address: string): string => {
  if (!address) return 'unknown';
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  if (!address.includes(':')) return address;
  const [head, tail = ''] = address.toLowerCase().split('::');
  const groups = head.split(':').filter(Boolean);
  const after = tail.split(':').filter(Boolean);
  const full = address.includes('::') ? [...groups, ...Array(Math.max(0, 8 - groups.length - after.length)).fill('0'), ...after] : groups;
  return full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
};
