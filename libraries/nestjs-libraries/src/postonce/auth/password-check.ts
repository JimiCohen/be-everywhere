/**
 * The stored form of a password nobody has: a random one, hashed once with the cost upstream uses,
 * its plain text thrown away. Checked against when an address has no account (D-199).
 */
export const NO_ACCOUNT_HASH = '$2b$10$OqYIsbptDxRKbISLbNCmaOkMkZYVJ5cYP9kdE5u0sUGPW75a4OMdu';

/**
 * Whether the password is the account's. The hash work is done whether or not there is an account,
 * so the time a sign-in takes does not tell who has one (D-199). `compare` is the server's own check.
 */
export const passwordMatches = (
  compare: (password: string, hash: string) => boolean,
  password: string,
  stored: string | null | undefined
): boolean => {
  const same = compare(password, stored || NO_ACCOUNT_HASH);
  return !!stored && same;
};
