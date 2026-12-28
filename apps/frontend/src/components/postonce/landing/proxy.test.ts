import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/helpers/utils/internal.fetch', () => ({
  internalFetch: vi.fn(async () => ({ json: async () => ({}) })),
}));

import { NextRequest } from 'next/server';
import { proxy } from '@gitroom/frontend/proxy';

const site = 'https://beeverywhere.org';

const visit = (path: string, cookie = '') =>
  proxy(new NextRequest(`${site}${path}`, { headers: cookie ? { cookie } : {} }));

/** Where the visitor is sent, or null when the request goes on to the page itself. */
const sentTo = async (path: string, cookie = '') => {
  const response = await visit(path, cookie);
  const location = response.headers.get('location');
  if (!location) {
    expect(response.headers.get('x-middleware-next'), path).toBe('1');
    return null;
  }
  return location.replace(site, '');
};

describe('D-150 the front door, through the real proxy', () => {
  beforeAll(() => {
    process.env.FRONTEND_URL = site;
    process.env.IS_GENERAL = 'true';
    process.env.DISABLE_REGISTRATION = 'true';
  });

  it('D-150 a signed-out visitor at / gets the landing page, not a redirect to sign-in', async () => {
    expect(await sentTo('/')).toBeNull();
    expect(await sentTo('/?fbclid=IwAR0abc')).toBeNull();
  });

  it('D-156 an app section written with percent codes still asks for sign-in', async () => {
    expect(await sentTo('/%6Caunches')).toBe('/auth');
  });

  it('D-150 a signed-in visitor at / still goes straight to the app', async () => {
    // D-195: to Schedule, where posts are written
    expect(await sentTo('/', 'auth=token')).toBe('/postonce/schedule');
  });

  it('D-150 an address nothing answers reaches the router, which answers 404', async () => {
    expect(await sentTo('/this-page-does-not-exist-xyz')).toBeNull();
    expect(await sentTo('/wp-admin')).toBeNull();
    expect(await sentTo('/this-page-does-not-exist-xyz', 'auth=token')).toBeNull();
  });

  it('D-150 the app sections still ask a signed-out visitor to sign in', async () => {
    expect(await sentTo('/launches')).toBe('/auth');
    expect(await sentTo('/postonce/schedule')).toBe('/auth');
    expect(await sentTo('/analytics?x=1')).toBe('/auth?x=1');
  });

  it('D-150 invite links and sign-in answers behave as before', async () => {
    expect(await sentTo('/?org=abc')).toBe('/auth?org=abc');
    expect(await sentTo('/', 'org=abc')).toBe('/auth');
    expect(await sentTo('/settings?code=abc')).toBe('/auth?code=abc&provider=GITHUB');
  });

  it('D-150 the pages that were public stay public, and closed sign-up stays closed', async () => {
    expect(await sentTo('/privacy')).toBeNull();
    expect(await sentTo('/terms')).toBeNull();
    expect(await sentTo('/source')).toBeNull();
    expect(await sentTo('/blog')).toBeNull();
    expect(await sentTo('/blog/what-is-bluesky', 'auth=token')).toBeNull();
    expect(await sentTo('/p/some-preview')).toBeNull();
    expect(await sentTo('/auth/login')).toBeNull();
    expect(await sentTo('/auth/register')).toBe('/auth/login');
    expect(await sentTo('/modal/dark/x')).toBe('/auth/login-required');
  });
});
