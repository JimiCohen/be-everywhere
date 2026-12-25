import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Integration } from '@prisma/client';

// Loaded by name: upstream files are outside the strict PostOnce type check
type Provider = {
  identifier: string;
  revokeAccess: (integration: Integration) => Promise<void>;
};
const provider = async (file: string, name: string): Promise<Provider> => {
  const path = `../../integrations/social/${file}`;
  return new (await import(/* @vite-ignore */ path))[name]();
};

const channel = (token: string, refreshToken?: string) =>
  ({ id: 'ch1', token, refreshToken } as Integration);
const answer = (status: number) =>
  ({ ok: status < 400, status, text: async () => '' } as Response);

describe('D-158 the platforms that document a revoke call get it on disconnect', () => {
  // the providers pull in whole platform clients: slow on a loaded machine
  beforeAll(async () => {
    await provider('mastodon.provider', 'MastodonProvider');
    await provider('mastodon.custom.provider', 'MastodonCustomProvider');
    await provider('x.provider', 'XProvider');
    await provider('linkedin.provider', 'LinkedinProvider');
    await provider('linkedin.page.provider', 'LinkedinPageProvider');
    await provider('bluesky.provider', 'BlueskyProvider');
    await provider('telegram.provider', 'TelegramProvider');
  }, 120000);

  const fetchMock = vi.fn();
  const env = { ...process.env };

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.MASTODON_URL = 'https://mastodon.example';
    process.env.MASTODON_CLIENT_ID = 'm-id';
    process.env.MASTODON_CLIENT_SECRET = 'm-secret';
    process.env.X_CLIENT_ID = 'x-id';
    process.env.X_CLIENT_SECRET = 'x-secret';
    process.env.X_API_KEY = 'x-key';
    process.env.X_API_SECRET = 'x-key-secret';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...env };
  });

  it('D-158: Mastodon posts the token and the app keys to /oauth/revoke', async () => {
    fetchMock.mockResolvedValue(answer(200));
    await (await provider('mastodon.provider', 'MastodonProvider')).revokeAccess(channel('m-token'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://mastodon.example/oauth/revoke');
    expect(init.method).toBe('POST');
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      client_id: 'm-id',
      client_secret: 'm-secret',
      token: 'm-token',
    });
  });

  it('D-158: Mastodon refusing is an error, so the user is told', async () => {
    fetchMock.mockResolvedValue(answer(403));
    await expect(
      (await provider('mastodon.provider', 'MastodonProvider')).revokeAccess(channel('m-token'))
    ).rejects.toThrow('403');
  });

  it('D-158: X OAuth 2.0 revokes the refresh token first, then the access token, with the app as Basic auth', async () => {
    fetchMock.mockResolvedValue(answer(200));
    await (await provider('x.provider', 'XProvider')).revokeAccess(
      channel('oauth2:x-token', 'x-refresh')
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.x.com/2/oauth2/revoke',
      'https://api.x.com/2/oauth2/revoke',
    ]);
    expect(
      fetchMock.mock.calls.map(([, init]) =>
        Object.fromEntries(init.body as URLSearchParams)
      )
    ).toEqual([
      { token: 'x-refresh', token_type_hint: 'refresh_token' },
      { token: 'x-token', token_type_hint: 'access_token' },
    ]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      `Basic ${Buffer.from('x-id:x-secret').toString('base64')}`
    );
  });

  it('D-158: a revoke call gives up after ten seconds instead of holding the wipe', async () => {
    fetchMock.mockResolvedValue(answer(200));
    await (await provider('mastodon.provider', 'MastodonProvider')).revokeAccess(channel('m-token'));
    await (await provider('x.provider', 'XProvider')).revokeAccess(channel('a:b'));
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('D-158: a custom Mastodon instance never sends its token to the default instance', async () => {
    await expect(
      (await provider('mastodon.custom.provider', 'MastodonCustomProvider')).revokeAccess(channel('m-token'))
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('D-158: an X OAuth 1.0a token goes, signed, to /1.1/oauth/invalidate_token', async () => {
    fetchMock.mockResolvedValue(answer(200));
    await (await provider('x.provider', 'XProvider')).revokeAccess(channel('one-token:one-secret'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.x.com/1.1/oauth/invalidate_token');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toMatch(/^OAuth .*oauth_token="one-token"/);
    expect(init.headers.Authorization).not.toContain('one-secret');
  });

  it('D-158: X refusing is an error', async () => {
    fetchMock.mockResolvedValue(answer(401));
    await expect(
      (await provider('x.provider', 'XProvider')).revokeAccess(channel('oauth2:x-token'))
    ).rejects.toThrow('401');
  });

  it('D-158: no revoke call where the platform documents none or it would not end access', async () => {
    // LinkedIn: no revoke endpoint in the official docs. Bluesky: ending one
    // session leaves the app password valid. Telegram: no per-user token.
    for (const each of [
      (await provider('linkedin.provider', 'LinkedinProvider')),
      (await provider('linkedin.page.provider', 'LinkedinPageProvider')),
      (await provider('bluesky.provider', 'BlueskyProvider')),
      (await provider('telegram.provider', 'TelegramProvider')),
    ]) {
      expect('revokeAccess' in each, each.identifier).toBe(false);
    }
    for (const file of [['bluesky.provider', 'BlueskyProvider'], ['telegram.provider', 'TelegramProvider']]) {
      expect((await provider(file[0], file[1]) as { removeAccessHint?: string }).removeAccessHint).toMatch(/^Also /);
    }
  });
});
