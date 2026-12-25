// Social sign-in buttons are shown only for providers the server can use
// (D-061). A button for a provider with no OAuth client sends people to an
// error page, which is a broken path a user can reach.
//
// Each entry lists the variables the backend provider in
// apps/backend/src/services/auth/providers reads. Only the provider names leave
// the server, never the values.
export const LOGIN_PROVIDER_ENV = {
  GITHUB: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
  // Upstream signs in with Google through the YouTube OAuth client.
  GOOGLE: ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
  GENERIC: [
    'POSTIZ_GENERIC_OAUTH',
    'POSTIZ_OAUTH_AUTH_URL',
    'POSTIZ_OAUTH_TOKEN_URL',
    'POSTIZ_OAUTH_USERINFO_URL',
    'POSTIZ_OAUTH_CLIENT_ID',
    'POSTIZ_OAUTH_CLIENT_SECRET',
  ],
  APPLE: ['APPLE_CLIENT_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'],
  FARCASTER: ['NEYNAR_CLIENT_ID', 'NEYNAR_SECRET_KEY'],
  // Upstream offers wallet sign-in only on the hosted, billed edition.
  WALLET: ['STRIPE_PUBLISHABLE_KEY'],
} as const;

export type LoginProvider = keyof typeof LOGIN_PROVIDER_ENV;

type Env = Record<string, string | undefined>;

export const configuredLoginProviders = (env: Env): LoginProvider[] =>
  (Object.keys(LOGIN_PROVIDER_ENV) as LoginProvider[]).filter((provider) =>
    LOGIN_PROVIDER_ENV[provider].every((name) => !!env[name]?.trim())
  );

// Upstream's choice of buttons for each edition, unchanged: the general
// edition offers the generic OAuth button when one is set up, otherwise
// Google, Apple, Farcaster and wallet; the other edition offers GitHub.
const upstreamLoginProviders = (
  isGeneral: boolean,
  genericOauth: boolean
): LoginProvider[] => {
  if (!isGeneral) {
    return ['GITHUB'];
  }
  if (genericOauth) {
    return ['GENERIC'];
  }
  return ['GOOGLE', 'APPLE', 'FARCASTER', 'WALLET'];
};

export const visibleLoginProviders = (
  isGeneral: boolean,
  genericOauth: boolean,
  configured: readonly string[]
): LoginProvider[] =>
  upstreamLoginProviders(isGeneral, genericOauth).filter((provider) =>
    configured.includes(provider)
  );
