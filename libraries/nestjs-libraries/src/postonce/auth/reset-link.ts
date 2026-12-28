type Env = Record<string, string | undefined>;

/** How long a password reset link works. */
export const RESET_LINK_MINUTES = 20;

// A moment that reads the same in every time zone: the command and the server need not share one.
const stamp = (date: Date) => date.toISOString();

/**
 * The link that lets one person choose a new password (D-197). The same link whether it is sent by email
 * or printed for the operator. It is used once: choosing a password ends every link made before.
 * `sign` is the server's own token signer.
 */
export const passwordResetLink = (
  userId: string,
  sign: (value: object, options: { expiresIn: number }) => string,
  env: Env,
  now: Date = new Date()
): string => {
  const token = sign(
    { id: userId, type: 'forgot', expires: stamp(new Date(now.getTime() + RESET_LINK_MINUTES * 60000)) },
    // it carries the user id, so it is only good for as long as the link
    { expiresIn: RESET_LINK_MINUTES * 60 }
  );
  return `${(env.FRONTEND_URL || '').replace(/\/+$/, '')}/auth/forgot/${token}`;
};

export interface ResetLinkDeps {
  /** The account that signs in with a password under this address, or null. */
  find: (email: string) => Promise<{ id: string; activated?: boolean } | null>;
  sign: (value: object, options: { expiresIn: number }) => string;
  env: Env;
  print: (line: string) => void;
}

/**
 * The operator's way in for someone who is locked out while email is down: prints the link on the
 * operator's screen and nowhere else. It changes nothing; the password changes only when the link is used.
 */
export const printResetLink = async (email: string, deps: ResetLinkDeps): Promise<void> => {
  const user = await deps.find(email);
  if (!user) {
    deps.print('No account signs in with a password under this address. Nothing was made.');
    return;
  }
  deps.print(`Works for ${RESET_LINK_MINUTES} minutes and once. Give it only to the person the address belongs to, not by a channel others can read:`);
  deps.print(passwordResetLink(user.id, deps.sign, deps.env));
  deps.print(`Account ${user.id}.`);
  if (user.activated === false) deps.print('This account has not confirmed its address yet: a new password alone will not let it sign in.');
};

/** The one line the server writes when a reset request fails before or while sending (D-198). */
export const RESET_REQUEST_FAILED = 'PostOnce sign-in: a password reset request failed:';

/**
 * The kind of an error and nothing it says: an error's text can hold an address, a link or a query.
 * Only a plain class name is passed on.
 */
export const errorKind = (err: unknown): string => {
  const name = err instanceof Error ? err.constructor?.name || err.name : '';
  return /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(name) ? name : 'Error';
};

