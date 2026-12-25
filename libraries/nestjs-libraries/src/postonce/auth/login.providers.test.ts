import { describe, expect, it } from 'vitest';
import {
  configuredLoginProviders,
  visibleLoginProviders,
} from './login.providers';

describe('D-061 social sign-in shows only configured providers', () => {
  it('D-061 lists no provider when no OAuth client is configured', () => {
    expect(configuredLoginProviders({ IS_GENERAL: 'true' })).toEqual([]);
  });

  it('D-061 needs every variable a provider reads, not just one', () => {
    expect(configuredLoginProviders({ YOUTUBE_CLIENT_ID: 'id' })).toEqual([]);
    expect(
      configuredLoginProviders({ YOUTUBE_CLIENT_ID: 'id', YOUTUBE_CLIENT_SECRET: ' ' })
    ).toEqual([]);
    expect(
      configuredLoginProviders({ YOUTUBE_CLIENT_ID: 'id', YOUTUBE_CLIENT_SECRET: 's' })
    ).toEqual(['GOOGLE']);
  });

  it('D-061 recognises GitHub, generic OAuth, Apple, Farcaster and wallet', () => {
    expect(
      configuredLoginProviders({
        GITHUB_CLIENT_ID: 'a',
        GITHUB_CLIENT_SECRET: 'b',
        POSTIZ_GENERIC_OAUTH: 'true',
        POSTIZ_OAUTH_AUTH_URL: 'u',
        POSTIZ_OAUTH_TOKEN_URL: 'u',
        POSTIZ_OAUTH_USERINFO_URL: 'u',
        POSTIZ_OAUTH_CLIENT_ID: 'c',
        POSTIZ_OAUTH_CLIENT_SECRET: 's',
        APPLE_CLIENT_ID: 'a',
        APPLE_TEAM_ID: 't',
        APPLE_KEY_ID: 'k',
        APPLE_PRIVATE_KEY: 'p',
        NEYNAR_CLIENT_ID: 'n',
        NEYNAR_SECRET_KEY: 's',
        STRIPE_PUBLISHABLE_KEY: 'pk',
      })
    ).toEqual(['GITHUB', 'GENERIC', 'APPLE', 'FARCASTER', 'WALLET']);
  });

  it('D-061 hides the Google button on the general edition without a Google client', () => {
    expect(visibleLoginProviders(true, false, [])).toEqual([]);
    expect(visibleLoginProviders(true, false, ['GOOGLE'])).toEqual(['GOOGLE']);
  });

  it('D-061 keeps upstream edition rules for which buttons may appear', () => {
    const all = ['GITHUB', 'GOOGLE', 'GENERIC', 'APPLE', 'FARCASTER', 'WALLET'];
    expect(visibleLoginProviders(false, false, all)).toEqual(['GITHUB']);
    expect(visibleLoginProviders(true, true, all)).toEqual(['GENERIC']);
    expect(visibleLoginProviders(true, false, all)).toEqual([
      'GOOGLE',
      'APPLE',
      'FARCASTER',
      'WALLET',
    ]);
  });
});
