import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));
vi.mock('@gitroom/helpers/utils/internal.fetch', () => ({
  internalFetch: vi.fn(async () => ({ json: async () => ({ register: false }) })),
}));

import Landing from '@gitroom/frontend/app/(app)/(preview)/page';
import NotFound from '@gitroom/frontend/app/(app)/not-found';
import UnknownAddress from '@gitroom/frontend/app/(app)/[...rest]/page';
import { legalMetadata } from '@gitroom/frontend/components/postonce/legal/legal.page';

/** The landing route as the server renders it, with these settings on the server. */
const landing = async (env: Record<string, string>) => {
  for (const name of ['DISABLE_REGISTRATION', 'POSTONCE_REGISTRATION_LOCK', 'POSTONCE_OPEN_REGISTRATION', 'POSTONCE_LEGAL_PAGES', 'OPENROUTER_API_KEY']) {
    vi.stubEnv(name, env[name] ?? '');
  }
  return renderToStaticMarkup(await Landing());
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('D-150 the landing route reads the server settings', () => {
  it('D-150 sign-up closed on the server: the page says so and offers sign-in', async () => {
    const html = await landing({ DISABLE_REGISTRATION: 'true' });
    expect(html).toMatch(/new accounts are not open yet/i);
    expect(html).not.toContain('href="/auth"');
  });

  it('D-156 with the nginx lock closed it never offers sign-up, whatever the app setting', async () => {
    expect(await landing({ POSTONCE_REGISTRATION_LOCK: 'nginx' })).toMatch(/new accounts are not open yet/i);
  });

  it('D-150 sign-up open: the one action is to create an account', async () => {
    const html = await landing({ POSTONCE_REGISTRATION_LOCK: 'nginx', POSTONCE_OPEN_REGISTRATION: 'true' });
    expect(html).toContain('href="/auth"');
    expect(html).not.toMatch(/new accounts are not open yet/i);
  });

  it('D-154 a draft of the legal pages is not linked; approved pages are', async () => {
    expect(await landing({ POSTONCE_LEGAL_PAGES: 'draft' })).not.toContain('href="/privacy"');
    expect(await landing({})).not.toContain('href="/privacy"');
    const approved = await landing({ POSTONCE_LEGAL_PAGES: 'true' });
    expect(approved).toContain('href="/privacy"');
    expect(approved).toContain('href="/terms"');
  });

  it('D-150 says drafting is switched on only when the AI key is on the server', async () => {
    expect(await landing({})).toMatch(/not switched on yet/i);
    expect(await landing({ OPENROUTER_API_KEY: 'a-key-for-this-test' })).toMatch(/drafts a version/i);
  });

  it('D-151 names no platform as working today: none is proven on the live site', async () => {
    const html = await landing({});
    expect(html).toMatch(/none is switched on yet/i);
    expect(html).not.toMatch(/working today/i);
  });
});

describe('D-154 a draft of the legal pages is kept out of search engines', () => {
  it('D-154 draft: noindex; approved or off: no such mark', () => {
    vi.stubEnv('POSTONCE_LEGAL_PAGES', 'draft');
    expect(legalMetadata('Title', 'What it is')).toMatchObject({ title: 'Title', robots: { index: false, follow: false } });
    vi.stubEnv('POSTONCE_LEGAL_PAGES', 'true');
    expect(legalMetadata('Title', 'What it is')).toEqual({ title: 'Title', description: 'What it is' });
  });
});

describe('D-152 an address nothing answers', () => {
  it('D-152 the catch-all route answers with Next\u2019s not-found signal, which carries the 404 status', () => {
    let thrown: { digest?: string } | undefined;
    try {
      UnknownAddress();
    } catch (error) {
      thrown = error as { digest?: string };
    }
    expect(thrown?.digest).toMatch(/^NEXT_HTTP_ERROR_FALLBACK;404$/);
  });

  it('D-152 the not-found file of the app shows the page in plain words', () => {
    expect(renderToStaticMarkup(<NotFound />)).toMatch(/this page does not exist/i);
  });
});
