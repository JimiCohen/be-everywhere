import { existsSync, readdirSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { APP_SECTIONS, GUIDE_PAGES, INDEXED_PAGES, OPEN_PAGES, signedOutVisit } from './public-site';

const appDir = resolve(__dirname, '../../../app');

/** Every address the app folder answers, as its first path segment ('' is the start page). */
const firstSegmentsOnDisk = () => {
  const found = new Set<string>();
  const walk = (dir: string, url: string[]) => {
    if (existsSync(join(dir, 'page.tsx')) || existsSync(join(dir, 'route.ts'))) {
      found.add(url[0] ?? '');
    }
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (!statSync(full).isDirectory()) continue;
      // a (group) folder is not part of the address
      walk(full, /^\(.*\)$/.test(name) ? url : [...url, name]);
    }
  };
  walk(appDir, []);
  return found;
};

const query = (text = '') => new URLSearchParams(text);

describe('D-150 one table of the site sections', () => {
  it('D-150 names every first path segment the app folder answers, and nothing else', () => {
    const expected = new Set<string>([
      '', // the landing page
      'api', // route handlers; proxy.ts never sees them
      '[...rest]', // the catch-all that answers 404
      ...APP_SECTIONS,
      ...[...INDEXED_PAGES, ...OPEN_PAGES, ...GUIDE_PAGES].map((page) => page.slice(1)),
    ]);
    expect([...firstSegmentsOnDisk()].sort()).toEqual([...expected].sort());
  });

  it('D-150 no section is also a page for search engines', () => {
    for (const page of [...INDEXED_PAGES, ...GUIDE_PAGES]) {
      expect(APP_SECTIONS).not.toContain(page.slice(1));
    }
  });
});

describe('D-150 what a signed-out visitor gets', () => {
  it('D-150 the bare address shows the landing page', () => {
    expect(signedOutVisit('/', query(), false)).toBe('landing');
  });

  it('D-150 tracking parameters that social networks add to a shared link do not hide it', () => {
    expect(signedOutVisit('/', query('fbclid=IwAR0abc'), false)).toBe('landing');
    expect(signedOutVisit('/', query('utm_source=google&utm_medium=social'), false)).toBe('landing');
  });

  it('D-150 an invite link, a sign-in answer or an invited visitor goes on to sign-up as before', () => {
    expect(signedOutVisit('/', query('org=abc'), false)).toBe('sign-in');
    expect(signedOutVisit('/', query('code=abc&state=xyz'), false)).toBe('sign-in');
    expect(signedOutVisit('/', query('provider=GOOGLE'), false)).toBe('sign-in');
    expect(signedOutVisit('/', query(), true)).toBe('sign-in');
  });

  it('D-150 a section of the app asks for sign-in', () => {
    for (const section of APP_SECTIONS) {
      expect(signedOutVisit(`/${section}`, query(), false), section).toBe('sign-in');
      expect(signedOutVisit(`/${section}/anything/below`, query(), false), section).toBe('sign-in');
    }
  });

  it('D-156 percent codes do not get an app section past the sign-in rule', () => {
    expect(signedOutVisit('/%6Caunches', query(), false)).toBe('sign-in');
    expect(signedOutVisit('/%73ettings/profile', query(), false)).toBe('sign-in');
    expect(signedOutVisit('/%zz', query(), false)).toBe('sign-in');
  });

  it('D-150 an address nothing answers is not found, instead of a sign-in page', () => {
    expect(signedOutVisit('/wp-admin', query(), false)).toBe('not-found');
    expect(signedOutVisit('/this-page-does-not-exist', query(), false)).toBe('not-found');
    expect(signedOutVisit('/launches-old', query(), false)).toBe('not-found');
    expect(signedOutVisit('/privacy/anything', query(), false)).toBe('not-found');
    expect(signedOutVisit('/Launches', query(), false)).toBe('not-found');
  });
});
