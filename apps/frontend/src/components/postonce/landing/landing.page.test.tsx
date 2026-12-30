import { createHash } from 'crypto';
import { existsSync } from 'fs';
import { resolve } from 'path';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));

import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { landingPlatforms } from '@gitroom/nestjs-libraries/postonce/publishing/live-platforms';
import { LANDING_DESCRIPTION, LANDING_STRUCTURED_DATA, LANDING_TITLE, LANDING_UPDATED, LandingPage } from './landing.page';
import { NotFoundPage } from './not-found.page';

type Props = ComponentProps<typeof LandingPage>;

const today: Props = {
  canRegister: false,
  platforms: landingPlatforms([]),
  drafts: false,
  legalLinks: false,
};

const render = (props: Partial<Props> = {}) => renderToStaticMarkup(<LandingPage {...today} {...props} />);

/** The words a visitor reads: tags and attributes removed, and the data for search engines left out. */
const words = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const links = (html: string) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({
    href: /href="([^"]*)"/.exec(attrs)?.[1] ?? '',
    classes: /class="([^"]*)"/.exec(attrs)?.[1] ?? '',
    text: words(inner).trim(),
  }));

const primaryActions = (html: string) => links(html).filter((link) => link.classes.includes('bg-btnPrimary'));

describe('D-150 the landing page says what the product does', () => {
  it('D-150 has one headline, the name and one sentence on what it does', () => {
    const html = render();
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(words(html)).toContain('Post once.');
    expect(words(html)).toContain(BRAND.name);
    expect(words(html)).toMatch(/a version for each platform/i);
  });

  it('D-156 reads left to right even when the app is set to a right-to-left language', () => {
    expect(render()).toMatch(/<main[^>]*\bdir="ltr"/);
    expect(renderToStaticMarkup(<NotFoundPage />)).toMatch(/<main[^>]*\bdir="ltr"/);
  });

  it('D-150 is marked as English, whatever language the rest of the app is in', () => {
    expect(render()).toMatch(/<main[^>]*\blang="en"/);
  });

  it('D-150 the page title and description are filled in and say the same thing', () => {
    expect(LANDING_TITLE).toContain(BRAND.name);
    expect(LANDING_DESCRIPTION.length).toBeGreaterThan(80);
    expect(LANDING_DESCRIPTION.length).toBeLessThanOrEqual(160);
  });
});

describe('D-150 one call to action, and it never leads to a closed door', () => {
  it('D-150 while sign-up is closed it says so, and the only action is to sign in', () => {
    const html = render({ canRegister: false });
    expect(words(html)).toMatch(/new accounts are not open yet/i);
    expect(primaryActions(html)).toEqual([expect.objectContaining({ href: '/auth/login', text: 'Sign in' })]);
    // /auth is the sign-up page
    expect(links(html).map((link) => link.href)).not.toContain('/auth');
  });

  it('D-150 when sign-up is open the one action is to create an account, with sign-in beside it', () => {
    const html = render({ canRegister: true });
    expect(words(html)).not.toMatch(/not open yet/i);
    expect(primaryActions(html)).toEqual([expect.objectContaining({ href: '/auth', text: 'Create your account' })]);
    expect(links(html)).toContainEqual(expect.objectContaining({ href: '/auth/login', text: 'Sign in' }));
  });
});

describe('D-162 while sign-up is closed the page says there is no date', () => {
  it('D-162 says new accounts are not open and that no opening date is set', () => {
    const text = words(render());
    expect(text).toMatch(/new accounts are not open yet, and there is no opening date\./i);
    expect(text).toMatch(/if you already have one, sign in\./i);
  });

  it('D-162 says nothing about a date once sign-up is open', () => {
    expect(words(render({ canRegister: true }))).not.toMatch(/opening date/i);
  });

  it('D-162 promises no date and asks for nothing: no "soon", no list to join, no address to write to', () => {
    const html = render();
    expect(words(html)).not.toMatch(/\bsoon\b|waiting list|waitlist|notify|sign up for|subscribe|@/i);
    expect(html).not.toMatch(/<(input|form|textarea)\b|mailto:/i);
  });
});

describe('D-151 the landing page names only platforms that truly work', () => {
  it('D-151 with no proven platform it says none is switched on, and lists what is built as not yet working', () => {
    const html = render();
    expect(words(html)).toMatch(/none is switched on yet/i);
    expect(words(html)).not.toMatch(/working today/i);
    for (const name of today.platforms.building) {
      expect(words(html)).toContain(name);
    }
  });

  it('D-151 a proven platform is listed as working, apart from the ones still being switched on', () => {
    const platforms = landingPlatforms([
      { platform: 'bluesky', verifiedOn: '2026-12-24', evidence: 'https://bsky.app/profile/example/post/abc' },
    ]);
    const html = render({ platforms });
    expect(words(html)).toMatch(/working today/i);
    expect(words(html)).not.toMatch(/none is switched on yet/i);
    const text = words(html);
    expect(text.indexOf('Bluesky')).toBeGreaterThan(text.search(/working today/i));
    expect(text.indexOf('Bluesky')).toBeLessThan(text.search(/still being switched on/i));
  });

  it('D-151 never names a platform PostOnce cannot publish to', () => {
    expect(words(render())).not.toMatch(/pinterest/i);
  });
});

describe('D-150 no claim the product cannot keep today', () => {
  it('D-150 without the AI key it does not say versions are drafted for you', () => {
    const text = words(render({ drafts: false }));
    expect(text).toMatch(/not switched on yet/i);
    expect(text).not.toMatch(/drafts a version/i);
  });

  it('D-150 without the AI key it says who writes the versions until then, and the step is not called "Write once"', () => {
    const text = words(render({ drafts: false }));
    expect(text).toMatch(/you write the version for each platform yourself/i);
    expect(text).toMatch(/write each version/i);
    expect(text).not.toMatch(/write once/i);
  });

  it('D-150 with the AI key it says what is drafted and what a draft is checked for (AR-8.3)', () => {
    const text = words(render({ drafts: true }));
    expect(text).toMatch(/drafts a version/i);
    expect(text).toMatch(/numbers, links, handles and quotes all come from what you wrote/i);
  });

  it('D-160 with the AI key it still says who writes a version that could not be drafted', () => {
    expect(words(render({ drafts: true }))).toMatch(/you write the other versions yourself, and any version it could not draft/i);
  });

  it('D-156 does not call the playbooks tested: the golden set has not run live (D-096)', () => {
    expect(words(render({ drafts: true }))).not.toMatch(/\btested\b/i);
  });

  it('D-156 the steps are about posting once, and say text only for that way of posting (D-093)', () => {
    const text = words(render());
    expect(text).toMatch(/how posting once works/i);
    expect(text).toMatch(/posting once works for text today/i);
    expect(text).toMatch(/pictures and video to Instagram, Facebook Pages, Threads, LinkedIn and X, and video to TikTok and YouTube, are built and not switched on yet/i);
  });

  it('D-156 a failed post: says what the app shows, promises no alert that cannot be sent today', () => {
    const text = words(render());
    expect(text).toMatch(/a post that fails is marked as failed in the app, never as sent/i);
    expect(text).not.toMatch(/you are told|alert|email|notif/i);
  });

  it('AR-0.2 says that nothing is cut or changed without telling the writer', () => {
    expect(words(render())).toMatch(/nothing is cut or changed without telling you/i);
  });

  it('D-156 approval is said of a version, not of everything the app can send', () => {
    const text = words(render());
    expect(text).toMatch(/a version goes out only after you approve it/i);
    expect(text).not.toMatch(/nothing goes out/i);
  });

  it('D-150 shows no price, because none has been decided', () => {
    for (const html of [render(), render({ canRegister: true, drafts: true })]) {
      expect(words(html)).not.toMatch(/[$€£]|\bpric|\bfree\b|per month|\/ ?month|\btrial\b|\bplans?\b/i);
    }
  });

  it('D-150 links to privacy and terms only when those pages are public (D-062)', () => {
    const off = links(render({ legalLinks: false })).map((link) => link.href);
    expect(off).not.toContain('/privacy');
    expect(off).not.toContain('/terms');
    const on = links(render({ legalLinks: true })).map((link) => link.href);
    expect(on).toContain('/privacy');
    expect(on).toContain('/terms');
  });

  it('D-178 links to the source code always: the licence asks for it whether or not those pages are on', () => {
    for (const legalLinks of [false, true]) {
      expect(links(render({ legalLinks })).map((link) => link.href)).toContain('/source');
    }
  });
});

describe('D-150, AR-7.4 the owner’s voice rules and the touch-target rule hold on the public pages', () => {
  const pages = {
    'landing, closed': render(),
    'landing, open': render({ canRegister: true, drafts: true, legalLinks: true }),
    'not found': renderToStaticMarkup(<NotFoundPage />),
  };

  it('D-150 no em dash or en dash anywhere a visitor reads', () => {
    for (const [name, html] of Object.entries(pages)) {
      expect(html, name).not.toMatch(/[\u2013\u2014]|&mdash;|&ndash;/);
    }
    expect(`${LANDING_TITLE} ${LANDING_DESCRIPTION}`).not.toMatch(/[\u2013\u2014]/);
  });

  it('AR-7.4 every link is at least 44 px tall', () => {
    for (const [name, html] of Object.entries(pages)) {
      const found = links(html);
      expect(found.length, name).toBeGreaterThan(0);
      for (const link of found) {
        expect(link.classes, `${name}: ${link.text || link.href}`).toMatch(/\bmin-h-\[(44|52)px\]/);
      }
    }
  });

  // tailwind.config.cjs has `raw` screens, and with those Tailwind writes no CSS for
  // `min-[390px]:` or `max-[...]:` classes: the class would sit in the markup and do nothing
  it('D-150 uses no size-by-screen class this Tailwind setup cannot produce', () => {
    for (const [name, html] of Object.entries(pages)) {
      expect(html, name).not.toMatch(/\b(min|max)-\[[^\]]+\]:/);
    }
  });
});

describe('D-161 the landing page answers what a visitor asks', () => {
  const bluesky = landingPlatforms([
    { platform: 'bluesky', verifiedOn: '2026-12-24', evidence: 'https://bsky.app/profile/example/post/abc' },
  ]);
  /** The answer under "What is not ready yet?", up to the footer. */
  const notReady = (props: Partial<Props> = {}) => {
    const text = words(render(props));
    const start = text.indexOf('What is not ready yet?');
    expect(start).toBeGreaterThan(-1);
    return text.slice(start, text.indexOf(`${BRAND.name} is run by`));
  };

  it('D-161 says what kind of product it is and why each platform gets its own version', () => {
    const text = words(render());
    expect(text).toContain(`What does ${BRAND.name} do?`);
    expect(text).toMatch(/scheduler for social media/i);
    expect(text).toMatch(/each platform has its own rules, such as length, hashtags and mentions/i);
    // ALL-1 blocks a caption that repeats another platform's, on Schedule only: the calendar composer has no such check (D-156)
    expect(text).toMatch(/posting once does not accept the same text pasted on two platforms/i);
  });

  it('D-161 that answer does not say who writes each version, so it holds with the AI on and off', () => {
    for (const drafts of [true, false]) {
      expect(words(render({ drafts })), `drafts ${drafts}`).toMatch(/each account needs its own version of the post/i);
    }
    expect(words(render({ drafts: false }))).not.toMatch(/gets its own version/i);
  });

  it('D-161 the platforms heading is the question, and its answer still follows the proven list (D-151)', () => {
    expect(render()).toMatch(/<h2[^>]*>Which platforms work today\?<\/h2>/);
    expect(words(render())).toMatch(/Which platforms work today\? None is switched on yet\./);
    expect(words(render({ platforms: bluesky }))).toMatch(/Which platforms work today\? Working today Bluesky/);
  });

  it('D-161 says an account can be disconnected, and what that removes here and on the platform (D-158)', () => {
    const text = words(render());
    expect(text).toMatch(/disconnect it at any time/i);
    expect(text).toMatch(new RegExp(`deletes the access ${BRAND.name} stored for that account`));
    // It asks only where the platform has such a call, and not while another channel uses the same login.
    // When it did not ask, or the platform said no, the app shows a note (disconnect.ts, menu.tsx).
    expect(text).toMatch(/where it can, it also asks the platform to cancel that access/i);
    expect(text).toMatch(/where it cannot, it tells you, so you can remove it in the platform's own settings/i);
    expect(text).not.toMatch(/cancels it there/i);
  });

  it('D-161 lists what is not ready yet, and only what truly is not', () => {
    expect(notReady()).toMatch(/new accounts/i);
    expect(notReady()).toMatch(/pictures and video/i);
    expect(notReady()).toMatch(/drafting the versions for you/i);
    const open = notReady({ canRegister: true, drafts: true });
    expect(open).not.toMatch(/new accounts/i);
    expect(open).not.toMatch(/drafting/i);
    expect(open).toMatch(/pictures and video/i);
  });

  it('D-161 every question is a heading of its own', () => {
    const headings = [...render().matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/g)].map(([, inner]) => words(inner).trim());
    for (const asked of [`What does ${BRAND.name} do?`, 'Which platforms work today?', "Can I take an account's access back?", 'What is not ready yet?']) {
      expect(headings, asked).toContain(asked);
    }
  });

  it('D-161 the first HTML carries at least 300 words, as the page stands today', () => {
    expect(words(render()).trim().split(' ').length).toBeGreaterThanOrEqual(300);
  });

  // The sitemap gives the day these words last changed. A change of words stops
  // here: whoever made it moves LANDING_UPDATED to that day (UTC) and records
  // the new fingerprint beside it. The test cannot check the day itself.
  it('D-161 a change to the words stops here and asks for the day in the sitemap to be moved', () => {
    const everyState = [
      render(),
      render({ canRegister: true }),
      render({ drafts: true }),
      render({ legalLinks: true }),
      render({ platforms: bluesky }),
      render({ platforms: landingPlatforms() }),
    ]
      .map(words)
      .join('\n');
    expect(
      `${LANDING_UPDATED} ${createHash('sha256').update(everyState).digest('hex').slice(0, 16)}`,
      'The words of the landing page changed: set LANDING_UPDATED to today (UTC) and put the new fingerprint here.'
    ).toBe('2026-12-30 877aa03510ca5e2c');
  });
});

describe('D-161 structured data: who runs the site and what the product is', () => {
  const scripts = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(([, inner]) => inner);
  const graph = (): Record<string, unknown>[] => JSON.parse(scripts(render())[0])['@graph'];
  const node = (type: string) => graph().find((entry) => entry['@type'] === type);

  it('D-161 the page carries it once, and it reads as JSON', () => {
    expect(scripts(render())).toHaveLength(1);
    expect(JSON.parse(scripts(render())[0])).toEqual(LANDING_STRUCTURED_DATA);
  });

  it('D-161 names the operator as the organisation and the product as the application', () => {
    expect(node('Organization')).toMatchObject({ name: BRAND.operator, url: BRAND.url });
    expect(node('SoftwareApplication')).toMatchObject({ name: BRAND.name, url: BRAND.url, description: LANDING_DESCRIPTION });
    expect(node('SoftwareApplication')?.publisher).toEqual({ '@id': node('Organization')?.['@id'] });
  });

  it('D-161 claims no price, rating, review or number of users: none exists', () => {
    // every field it has is listed here, so a new one is a decision and not an accident
    const fields = new Set<string>();
    JSON.stringify(LANDING_STRUCTURED_DATA, (key, value) => (/^\d*$/.test(key) || fields.add(key), value));
    expect([...fields].sort()).toEqual(
      ['@context', '@graph', '@id', '@type', 'applicationCategory', 'description', 'image', 'logo', 'name', 'operatingSystem', 'publisher', 'url'].sort()
    );
    expect(JSON.stringify(LANDING_STRUCTURED_DATA)).not.toMatch(/[$€£]|\bfree\b|\busers\b|\bcustomers\b/i);
  });

  it('D-161 every address is on the home domain, and every picture it names exists', () => {
    const addresses = [...JSON.stringify(LANDING_STRUCTURED_DATA).matchAll(/"(https?:\/\/[^"]+)"/g)].map(([, address]) => address);
    for (const address of addresses.filter((entry) => entry !== 'https://schema.org')) {
      expect(address.startsWith(BRAND.url), address).toBe(true);
    }
    const pictures = addresses.filter((address) => /\.(png|svg|jpg)$/.test(address));
    expect(pictures.length).toBeGreaterThan(0);
    for (const picture of pictures) {
      expect(existsSync(resolve(__dirname, '../../../../public', picture.slice(BRAND.url.length + 1))), picture).toBe(true);
    }
  });

  it('D-161 says the same whatever the page shows: nothing in it follows a setting', () => {
    expect(scripts(render({ canRegister: true, drafts: true, legalLinks: true }))).toEqual(scripts(render()));
  });

  it('D-161 nothing in it can close the script tag early', () => {
    expect(scripts(render())[0]).not.toContain('<');
  });
});

describe('D-152 a real 404 page', () => {
  const html = renderToStaticMarkup(<NotFoundPage />);

  it('D-152 says the page does not exist, in plain words', () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(words(html)).toMatch(/this page does not exist/i);
    expect(words(html)).toContain('404');
  });

  it('D-152 offers one way on: the start page', () => {
    expect(primaryActions(html)).toEqual([expect.objectContaining({ href: '/' })]);
  });
});
