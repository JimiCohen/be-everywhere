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
    await provider('tiktok.provider', 'TiktokProvider');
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
    process.env.TIKTOK_CLIENT_ID = 't-id';
    process.env.TIKTOK_CLIENT_SECRET = 't-secret';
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

  // https://developers.tiktok.com/docs/en/oauth-revoke-a-user-access-token
  const tiktok = (tokenExpiration: Date) =>
    ({ ...channel('t-token', 't-refresh'), tokenExpiration } as Integration);
  const inAnHour = () => new Date(Date.now() + 3600_000);
  const anHourAgo = () => new Date(Date.now() - 3600_000);
  const says = (status: number, body: string) =>
    ({ ok: status < 400, status, text: async () => body } as Response);

  it('D-185: TikTok gets the access token and the app keys at /v2/oauth/revoke/', async () => {
    fetchMock.mockResolvedValue(says(200, '{}'));
    await (await provider('tiktok.provider', 'TiktokProvider')).revokeAccess(tiktok(inAnHour()));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://open.tiktokapis.com/v2/oauth/revoke/');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      client_key: 't-id',
      client_secret: 't-secret',
      token: 't-token',
    });
  });

  it('D-185: a TikTok token lives two hours, so one that ran out is renewed first and the new one is revoked', async () => {
    fetchMock
      .mockResolvedValueOnce(says(200, JSON.stringify({ access_token: 't-new', refresh_token: 't-refresh-2' })))
      .mockResolvedValueOnce(says(200, ''));
    await (await provider('tiktok.provider', 'TiktokProvider')).revokeAccess(tiktok(anHourAgo()));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://open.tiktokapis.com/v2/oauth/token/',
      'https://open.tiktokapis.com/v2/oauth/revoke/',
    ]);
    const [renew, revoke] = fetchMock.mock.calls.map(([, init]) => Object.fromEntries(init.body as URLSearchParams));
    expect(renew).toMatchObject({ grant_type: 'refresh_token', refresh_token: 't-refresh' });
    expect(revoke.token).toBe('t-new');
    for (const [, init] of fetchMock.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('D-185: TikTok refusing is an error, also when it answers 200, and no token is in the message', async () => {
    const refused = JSON.stringify({ error: 'invalid_request', error_description: 'The request parameters are malformed.', log_id: '1' });
    const p = await provider('tiktok.provider', 'TiktokProvider');
    for (const status of [200, 400]) {
      for (const when of [inAnHour(), anHourAgo()]) {
        fetchMock.mockReset().mockResolvedValue(says(status, refused));
        const error = await p.revokeAccess(tiktok(when)).then(() => null, (e: Error) => e);
        expect(error?.message).toMatch(/TikTok/);
        expect(error?.message).not.toMatch(/t-token|t-refresh|t-secret/);
        // a renewal that is refused leaves nothing to revoke
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }
    }
  });

  it('D-185: TikTok is asked only for what a post needs, and nothing that needs another permission is read', async () => {
    const p = (await provider('tiktok.provider', 'TiktokProvider')) as unknown as {
      scopes: string[];
      authenticate: (p: { code: string; codeVerifier: string }) => Promise<Record<string, unknown>>;
      refreshToken: (t: string) => Promise<Record<string, unknown>>;
    };
    expect([...p.scopes].sort()).toEqual(['user.info.basic', 'video.publish']);
    const json = (body: object) => ({ ok: true, status: 200, json: async () => body } as Response);
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/oauth/token/')
        ? json({ access_token: 't-new', refresh_token: 't-2', expires_in: 7200, scope: 'user.info.basic,video.publish' })
        : url.includes('/creator_info/')
        ? json({ data: { creator_username: 'owner.handle' } })
        : json({ data: { user: { open_id: 'open-1', display_name: 'Owner', avatar_url: 'https://p.example/a.jpg' } } })
    );
    // the handle comes with the permission to post; a renewal does not store one
    expect(await p.authenticate({ code: 'c', codeVerifier: 'v' })).toMatchObject({ id: 'open1', name: 'Owner', username: 'owner.handle' });
    expect(await p.refreshToken('t-refresh')).toMatchObject({ id: 'open1', name: 'Owner', username: '' });
    const read = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/user/info/'));
    expect(read).toHaveLength(2);
    // username needs user.info.profile
    for (const url of read) expect(url).not.toContain('username');
  });

  // https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke
  it.each([['youtube.provider', 'YoutubeProvider', 'gmb'], ['gmb.provider', 'GmbProvider', 'youtube']])('D-204: %s ends the grant at Google with the refresh token, in the body', async (file, name, other) => {
    const p = (await provider(file, name)) as Provider & { sharesGrantWith: string[]; forgetRemoved: boolean };
    fetchMock.mockResolvedValue(answer(200));
    await p.revokeAccess(channel('g-token', 'g-refresh'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://oauth2.googleapis.com/revoke');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ token: 'g-refresh' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Google keeps one grant for the whole app, and asks that a removed channel is forgotten
    expect(p.sharesGrantWith).toEqual([other]);
    expect(p.forgetRemoved).toBe(true);
    fetchMock.mockResolvedValue(answer(400));
    const refused = await p.revokeAccess(channel('g-token', 'g-refresh')).then(() => null, (e: Error) => e);
    expect(refused?.message).toContain('400');
    expect(refused?.message).not.toMatch(/g-token|g-refresh/);
  }, 60000);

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
