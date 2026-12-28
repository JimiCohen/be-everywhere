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
import { landingPlatforms } from '@gitroom/nestjs-libraries/postonce/publishing/live-platforms';

/** The landing route as the server renders it, with these settings on the server. */
const landing = async (env: Record<string, string>) => {
  for (const name of ['DISABLE_REGISTRATION', 'POSTONCE_REGISTRATION_LOCK', 'POSTONCE_OPEN_REGISTRATION', 'POSTONCE_LEGAL_PAGES', 'OPENROUTER_API_KEY', 'POSTONCE_AI_DRAFTING', 'EMAIL_PROVIDER', 'RESEND_API_KEY', 'EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME']) {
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
    // D-197: sign-up is only open while the site can send email
    const html = await landing({ POSTONCE_REGISTRATION_LOCK: 'nginx', POSTONCE_OPEN_REGISTRATION: 'true', EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'made-up', EMAIL_FROM_ADDRESS: 'a@example.test', EMAIL_FROM_NAME: 'Test' });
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

  it('D-190 says drafting works only with the AI key and the switch set after a real draft on live', async () => {
    expect(await landing({})).toMatch(/not switched on yet/i);
    // the key alone proves nothing: the account behind it may hold no credit
    const keyAlone = await landing({ OPENROUTER_API_KEY: 'a-key-for-this-test' });
    expect(keyAlone).toMatch(/not switched on yet/i);
    expect(keyAlone).not.toMatch(/drafts a version/i);
    expect(await landing({ POSTONCE_AI_DRAFTING: 'true' })).toMatch(/not switched on yet/i);
    expect(await landing({ OPENROUTER_API_KEY: 'a-key-for-this-test', POSTONCE_AI_DRAFTING: 'yes' })).toMatch(/not switched on yet/i);
    expect(await landing({ OPENROUTER_API_KEY: 'a-key-for-this-test', POSTONCE_AI_DRAFTING: 'true' })).toMatch(/drafts a version/i);
  });

  it('D-151 names as working today exactly the platforms proven on the live site', async () => {
    const html = await landing({});
    const { working, building } = landingPlatforms();
    expect(working).toEqual(['Mastodon']);
    expect(html).not.toMatch(/none is switched on yet/i);
    const [workingPart, buildingPart] = html.split(/being switched on/i);
    expect(workingPart).toContain('Mastodon');
    for (const name of building) expect(buildingPart, name).toContain(name);
    expect(buildingPart).not.toContain('Mastodon');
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
