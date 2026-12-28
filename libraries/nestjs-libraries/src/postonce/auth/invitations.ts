import { mailReady } from './mail-ready';

/**
 * The invitation list (D-192): the addresses that may sign up while sign-up is closed.
 * It is a setting, POSTONCE_INVITED_EMAILS, separated by commas. Unset or empty invites nobody.
 */
type Env = Record<string, string | undefined>;

export const normaliseAddress = (address: string | null | undefined): string => (address || '').trim().toLowerCase();

const invited = (env: Env): Set<string> =>
  new Set(
    (env.POSTONCE_INVITED_EMAILS || '')
      .split(',')
      .map(normaliseAddress)
      // "name@host": an entry that is not an address invites nobody
      .filter((entry) => /^[^@\s]+@[^@\s]+$/.test(entry))
  );

/** The listed addresses, normalised. For the server only. */
export const invitedAddresses = (env: Env): string[] => [...invited(env)];

export const invitationsOn = (env: Env): boolean => invited(env).size > 0;

/**
 * The whole address, in its normalised form: trimmed and lower case, which is how sign-up stores it.
 * Nothing else is folded, look-alike Unicode letters included: an address that is stored differently is another account. "ada+x@" and "a.da@" are other addresses than "ada@", also where a mail
 * host would deliver them to the same box: folding them would turn one invitation into many accounts.
 */
export const isInvited = (address: string | null | undefined, env: Env): boolean => {
  const asked = normaliseAddress(address);
  return !!asked && invited(env).has(asked);
};

/**
 * Whether an invitation lets this sign-up through the app's lock. The list opens nothing by itself:
 * the owner must also have opened nginx's lock (POSTONCE_OPEN_REGISTRATION=true), and the address must be
 * proven: by the sign-in provider saying it is verified, or, for the form, by the code of the personal
 * invitation link (D-196). And only while the site can send email (D-197): an account made without it could
 * not reset a forgotten password.
 */
export const invitationPasses = (address: string | null | undefined, verified: boolean, env: Env): boolean =>
  env.POSTONCE_OPEN_REGISTRATION === 'true' && mailReady(env) && verified === true && isInvited(address, env);

/**
 * What a refused sign-up is told. While sign-up is closed the words are always the ones of closed
 * sign-up, so they tell neither who is invited nor who has an account, and never show the list.
 */
export const signUpRefusal = (env: Env, otherwise: string): string =>
  env.DISABLE_REGISTRATION === 'true' ? 'Registration is disabled' : otherwise;
