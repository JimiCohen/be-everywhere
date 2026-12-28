import { mailMissing, mailReady } from './mail-ready';
import { createHmac, timingSafeEqual } from 'crypto';
import { invitedAddresses, isInvited, normaliseAddress } from './invitations';

/**
 * The personal invitation link (D-196). Being on the list is not enough to sign up with the form:
 * anyone can type an invited address. The owner's command prints one link per listed address, and the
 * form sign-up needs the code in it. The code is an HMAC of the address under a key derived from the
 * server's own secret, so nothing is stored, and it stops working the moment the address leaves the list.
 *
 * The code travels after "#", which a browser sends to no server: it reaches no access log, no proxy
 * and no Referer. The page takes it out of the address bar when it loads.
 */
type Env = Record<string, string | undefined>;

const PURPOSE = 'postonce:invitation-link:v1';

const key = (env: Env): Buffer | null => (env.JWT_SECRET ? createHmac('sha256', env.JWT_SECRET).update(PURPOSE).digest() : null);

/** Null when the server has no secret to derive the key from: then no code exists and none matches. */
export const invitationCode = (address: string | null | undefined, env: Env): string | null => {
  const derived = key(env);
  const asked = normaliseAddress(address);
  return derived && asked ? createHmac('sha256', derived).update(asked).digest('base64url') : null;
};

/** True only for the code of this very address, while the address is on the list. Compared in constant time. */
export const invitationCodeMatches = (address: string | null | undefined, code: unknown, env: Env): boolean => {
  const expected = isInvited(address, env) ? invitationCode(address, env) : null;
  if (!expected || typeof code !== 'string') return false;
  const mine = Buffer.from(expected);
  const theirs = Buffer.from(code);
  return mine.length === theirs.length && timingSafeEqual(mine, theirs);
};

export const INVITATION_PATH = '/auth';
export const INVITATION_MARK = '#invite=';

/** One line per listed address, for the owner's screen only. */
export const invitationLinks = (env: Env): { address: string; link: string }[] => {
  const site = (env.FRONTEND_URL || '').replace(/\/+$/, '');
  return invitedAddresses(env).flatMap((address) => {
    const code = invitationCode(address, env);
    return code ? [{ address, link: `${site}${INVITATION_PATH}${INVITATION_MARK}${code}` }] : [];
  });
};

/** The command: prints the links and says what else must be true for them to work. */
export const printInvitationLinks = (env: Env, print: (line: string) => void): void => {
  const links = invitationLinks(env);
  if (!links.length) {
    print('No invitation links: POSTONCE_INVITED_EMAILS holds no address, or the server has no secret.');
    return;
  }
  for (const { address, link } of links) print(`${address}  ${link}`);
  print('Send each link to its own address only. A link works for that address alone and stops when the address leaves the list.');
  if (env.POSTONCE_OPEN_REGISTRATION !== 'true') print('Not usable yet: sign-up for invited people is not open (POSTONCE_OPEN_REGISTRATION).');
  // D-197: without email nobody could reset a forgotten password, so no invitation is accepted
  if (!mailReady(env)) print(`Not usable yet: the site cannot send email. Missing: ${mailMissing(env).join(', ')}.`);
};
