import { createHmac } from 'crypto';
import { RESET_LINK_MINUTES } from './reset-link';

type Env = Record<string, string | undefined>;
type Counter = { incr(key: string): Promise<number>; expire(key: string, seconds: number): Promise<unknown> };

/**
 * One address gets one reset email for as long as a link works, whoever asks and from wherever
 * (D-199): 3 an hour. Counted by the link's lifetime and not by the hour on purpose: once the count
 * says no, a link sent to that address is still working, so a stranger asking in someone's name
 * cannot keep the owner from resetting. The owner uses the newest email they have.
 */
export const RESET_EMAILS_PER_HOUR = 60 / RESET_LINK_MINUTES;

export const RESET_EMAIL_HELD_BACK = `PostOnce sign-in: a reset email was held back: its address got one in the last ${RESET_LINK_MINUTES} minutes`;

/** How long the count may take. The cache queues commands while it is away and would never answer. */
export const RESET_COUNT_WAIT_MS = 3000;

/**
 * The name the count is kept under: a keyed hash of the address, never the address. Keyed with a
 * value made from the server's secret, so the names cannot be matched against a list of addresses
 * by someone who reads the cache. Null without a secret.
 */
export const resetEmailKey = (address: string, env: Env, now: Date = new Date()): string | null => {
  if (!env.JWT_SECRET) return null;
  const key = createHmac('sha256', env.JWT_SECRET).update('postonce:reset-email-limit:v1').digest();
  const name = createHmac('sha256', key).update(address.trim().toLowerCase()).digest('base64url');
  const window = Math.floor(now.getTime() / (RESET_LINK_MINUTES * 60000));
  return `postonce:reset-emails:${window}:${name}`;
};

/**
 * Whether a reset email may go to this address now. The per-visitor limit (D-191) does not stop
 * many visitors from filling one person's inbox; this does. The first one held back in a window
 * leaves one fixed line without the address, so "I asked and nothing came" can be told from a mail
 * fault. If the count cannot be kept, or does not answer in time, it throws and nothing is sent:
 * the limit is never skipped.
 */
export const resetEmailAllowed = async (
  counter: Counter,
  address: string,
  env: Env,
  now: Date = new Date(),
  log: (line: string) => void = console.log,
  waitMs: number = RESET_COUNT_WAIT_MS
): Promise<boolean> => {
  const key = resetEmailKey(address, env, now);
  if (!key) throw new Error('no secret to count reset emails with');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the count of reset emails did not answer')), waitMs);
  });
  try {
    const count = await Promise.race([counter.incr(key), late]);
    if (count === 1) await Promise.race([counter.expire(key, RESET_LINK_MINUTES * 120), late]);
    if (count === 2) log(RESET_EMAIL_HELD_BACK);
    return count === 1;
  } finally {
    clearTimeout(timer);
  }
};
