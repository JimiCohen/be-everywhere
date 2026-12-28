import { readFileSync } from 'fs';
import { resolve } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import robots from '@gitroom/frontend/app/robots';
import sitemap from '@gitroom/frontend/app/sitemap';
import { config } from '@gitroom/frontend/proxy';
import { LANDING_UPDATED } from './landing.page';
import { APP_SECTIONS, INDEXED_PAGES } from './public-site';

const root = resolve(__dirname, '../../../../../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8');

const rules = () => {
  const found = robots().rules;
  return Array.isArray(found) ? found : [found];
};
const list = (value?: string | string[]) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

// a rule closes every address that starts with it; one ending in `$` closes that address only
const closedBy = (address: string) =>
  rules()
    .flatMap((rule) => list(rule.disallow))
    .filter((rule) => (rule.endsWith('$') ? address === rule.slice(0, -1) : address.startsWith(rule)));

describe('D-152 robots.txt', () => {
  it('D-152 points at the sitemap on the home domain', () => {
    expect(robots().sitemap).toBe(`${BRAND.url}/sitemap.xml`);
  });

  it('D-152 keeps search engines out of the app, the sign-in pages and the API', () => {
    for (const section of APP_SECTIONS.filter((name) => name !== 'p')) {
      expect(closedBy(`/${section}`), `/${section}`).not.toEqual([]);
      expect(closedBy(`/${section}/x`), `/${section}/x`).not.toEqual([]);
    }
    for (const address of ['/api/auth/login', '/auth', '/auth/login', '/launches', '/settings', '/postonce/schedule']) {
      expect(closedBy(address), address).not.toEqual([]);
    }
  });

  it('D-152 blocks none of the pages meant to be found', () => {
    for (const page of ['/', ...INDEXED_PAGES, BRAND.shareImage, BRAND.logo]) {
      expect(closedBy(page), page).toEqual([]);
    }
  });

  it('D-156 a section never closes a page whose name only starts the same way', () => {
    for (const page of ['/privacy', '/pricing', '/media-kit', '/administrators']) {
      expect(closedBy(page), page).toEqual([]);
    }
  });

  it('D-156 shared previews and uploaded pictures stay readable for link cards and for platforms that fetch by address', () => {
    for (const address of ['/p/some-preview', '/uploads/2026/12/24/picture.png']) {
      expect(closedBy(address), address).toEqual([]);
    }
  });
});

describe('D-152 sitemap.xml', () => {
  afterEach(() => {
    delete process.env.POSTONCE_LEGAL_PAGES;
  });
  const urls = () => sitemap().map((entry) => entry.url);

  it('D-152 lists the landing page on the home domain', () => {
    expect(urls()).toEqual([BRAND.url]);
  });

  it('D-152 lists privacy and terms only once the owner has approved them, not as drafts (D-062)', () => {
    process.env.POSTONCE_LEGAL_PAGES = 'draft';
    expect(urls()).toEqual([BRAND.url]);
    process.env.POSTONCE_LEGAL_PAGES = 'true';
    expect(urls()).toEqual([BRAND.url, `${BRAND.url}/privacy`, `${BRAND.url}/terms`]);
  });
});

describe('D-161 the sitemap says when the landing page last changed', () => {
  it('D-161 gives the day the words of the page last changed, as a plain date', () => {
    expect(sitemap()[0]).toEqual({ url: BRAND.url, lastModified: LANDING_UPDATED });
    expect(LANDING_UPDATED).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('D-161 never a day that has not come yet', () => {
    expect(Date.parse(`${LANDING_UPDATED}T00:00:00Z`)).toBeLessThanOrEqual(Date.now());
  });
});

describe('D-161 the IndexNow key file', () => {
  const KEY = '75a312d13feb54c2e38223361226e881';

  it('D-161 sits at the site root and holds exactly its own name', () => {
    expect(file(`apps/frontend/public/${KEY}.txt`)).toBe(KEY);
  });

  it('D-161 is answered as a file: the sign-in redirect does not run for it and robots.txt does not close it', () => {
    expect(new RegExp(`^${config.matcher}$`).test(`/${KEY}.txt`)).toBe(false);
    expect(new RegExp(`^${config.matcher}$`).test('/launches')).toBe(true);
    expect(closedBy(`/${KEY}.txt`)).toEqual([]);
  });
});

describe('D-153 security headers on every answer', () => {
  const nginx = file('var/docker/nginx.conf');
  const lines = nginx.split('\n').map((line) => line.trim());
  const block = (opening: string) => {
    const start = nginx.indexOf(opening);
    expect(start, opening).toBeGreaterThan(-1);
    let depth = 0;
    for (let i = start; i < nginx.length; i++) {
      if (nginx[i] === '{') depth++;
      if (nginx[i] === '}' && --depth === 0) return nginx.slice(start, i + 1);
    }
    throw new Error(`${opening} is never closed`);
  };
  // each `location ... { }` statement; a comment that only says the word is not one
  const locations = () => [...nginx.matchAll(/^[ \t]*(location [^{\n]*\{)/gm)].map((match) => block(match[1]));
  const headers = ['Strict-Transport-Security', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy'];
  const sets = (text: string, header: string) => new RegExp(`^\\s*add_header ${header} "[^"]+" always;$`, 'm').test(text);

  it('D-153 the server sends all four, also on error answers', () => {
    // what the server block sets itself, outside its locations
    const server = locations().reduce((text, location) => text.replace(location, ''), block('server {'));
    expect(server).not.toMatch(/^[ \t]*location /m);
    for (const header of headers) {
      expect(sets(server, header), header).toBe(true);
    }
  });

  it('D-153 a location with headers of its own repeats them, since nginx does not inherit there', () => {
    const own = locations().filter((text) => text.includes('add_header'));
    expect(own.map((text) => text.split('\n')[0])).toEqual(['location /uploads/ {']);
    for (const location of own) {
      for (const header of headers) {
        expect(sets(location, header), `${location.split('\n')[0]} ${header}`).toBe(true);
      }
    }
  });

  it('D-153 HSTS covers this host only: other names under the domain are the owner’s call', () => {
    expect(nginx).not.toMatch(/includeSubDomains|preload/);
  });

  it('D-153 does not say which software answers', () => {
    expect(lines).toContain('proxy_hide_header X-Powered-By;');
  });

  it('D-153 keeps the line fly.toml rewrites to close sign-up', () => {
    expect(lines.filter((line) => line === 'location /api/ {')).toHaveLength(1);
    expect(file('fly.toml')).toContain('s#location /api/ {#');
  });

  it('D-153 every line is a whole nginx statement', () => {
    for (const line of lines.filter((text) => text && !text.startsWith('#'))) {
      expect(line, line).toMatch(/(;|\{|\})(\s*#.*)?$/);
    }
    expect(nginx.split('{').length).toBe(nginx.split('}').length);
    expect((nginx.match(/"/g) || []).length % 2).toBe(0);
  });

  it('D-153 the image build checks the nginx file, so a mistake stops the build and not the site', () => {
    const docker = file('Dockerfile.fly');
    expect(docker.indexOf('RUN nginx -t')).toBeGreaterThan(docker.indexOf('COPY var/docker/nginx.conf'));
  });
});

describe('D-172 a login typed into a form never reaches a log', () => {
  const nginx = file('var/docker/nginx.conf');

  it('D-172 it travels after the # of the address, which a browser never sends to a server', () => {
    const form = file('apps/frontend/src/components/launches/add.provider.component.tsx');
    // a password, the cookies of a signed-in browser, and a wallet's answer
    expect(form.match(/#code=\$\{encodeURIComponent\(/g)).toHaveLength(3);
    expect(form).not.toMatch(/[?&]code=/);
  });

  it('D-172 the page that uses it reads it there and takes it out of the address bar and the history', () => {
    const page = file('apps/frontend/src/components/launches/continue.integration.tsx');
    expect(page).toContain('window.location.hash');
    expect(page).toContain('window.history.replaceState(');
    // while the page renders, the address is still the one before it: only an effect sees the login
    const effect = page.indexOf('useEffect(() => {');
    expect(effect).toBeGreaterThan(-1);
    expect(page.indexOf('window.location.hash.substring(1)).get(')).toBeGreaterThan(effect);
  });

  it('D-172 the web server keeps the page of a request and not what follows it, where platforms put their one-time codes', () => {
    const format = /log_format\s+(\w+)\s+([^;]+);/.exec(nginx);
    expect(format).not.toBeNull();
    // D-197: the page, through a map that also drops the token of a reset or activation link
    expect(format![2]).toContain('$postonce_logged_uri');
    expect(nginx).toMatch(/map \$uri \$postonce_logged_uri \{[^}]*default\s+\$uri;/);
    expect(format![2]).not.toMatch(/\$(request|request_uri|args|query_string|http_referer|arg_\w+)\b/);
    expect(nginx.match(/access_log[^;]*;/g)).toEqual([expect.stringMatching(new RegExp(`access\\.log ${format![1]};$`))]);
  });

  it('D-172 a failed connect waits for the person instead of leaving after three seconds', () => {
    const page = file('apps/frontend/src/components/launches/continue.integration.tsx');
    expect(page).not.toContain('<Redirect url="/launches" delay={3000} />');
    expect(page).toContain("t('postonce_back_to_channels', 'Back to your channels')");
  });

  it('D-172 the channels a person can connect come first in the list', () => {
    expect(file('apps/frontend/src/components/launches/add.provider.component.tsx')).toContain(
      '.sort((a, b) => Number(a.configured === false) - Number(b.configured === false))'
    );
  });
});

describe('D-155 a link to the site shows a picture and a description when shared', () => {
  it('D-155 the share picture exists and is 1200 by 630', () => {
    const png = readFileSync(resolve(root, 'apps/frontend/public', BRAND.shareImage.slice(1)));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    // small enough for a phone on a slow line
    expect(png.length).toBeLessThan(300_000);
  });
});

describe('D-156 the sign-up lock is named where it is applied', () => {
  it('D-156 fly.toml tells the pages about the nginx lock, and its web command holds that lock', () => {
    const fly = file('fly.toml');
    expect(fly).toMatch(/^\s*POSTONCE_REGISTRATION_LOCK = "nginx"$/m);
    expect(fly).toMatch(/\[ "\$POSTONCE_OPEN_REGISTRATION" = "true" \] \|\| sed -i/);
  });

  it('D-180 the lock covers every way the app itself would read the address, and nothing else', () => {
    // the app does not mind capitals or a slash at the end; nginx has the last word on what it sees
    const rule = file('fly.toml').match(/location ~\* (\S+) \{ return 403; \}/)?.[1];
    const closed = new RegExp(rule!, 'i');
    for (const path of ['register', 'Register', 'register/', 'REGISTER/', 'oauth/google', 'OAuth/google/redirect', 'oauth/generic/exists']) {
      expect(closed.test(`/api/auth/${path}`), path).toBe(true);
    }
    for (const path of ['/api/auth/login', '/api/auth/can-register', '/api/auth/forgot', '/api/integrations/social/x', '/integrations/social/x', '/auth/login']) {
      expect(closed.test(path), path).toBe(false);
    }
  });
});
