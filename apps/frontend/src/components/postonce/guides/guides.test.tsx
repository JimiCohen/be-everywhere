import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('@gitroom/helpers/utils/internal.fetch', () => ({
  internalFetch: vi.fn(async () => ({ json: async () => ({ register: false }) })),
}));

import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { LIVE_PLATFORMS, PROVEN_ON_LIVE } from '@gitroom/nestjs-libraries/postonce/publishing/live-platforms';
import sitemap from '@gitroom/frontend/app/sitemap';
import Landing from '@gitroom/frontend/app/(app)/(preview)/page';
import BlogIndex, { generateMetadata as indexMetadata } from '@gitroom/frontend/app/(app)/(preview)/blog/page';
import BlogGuide, { generateMetadata as pageMetadata } from '@gitroom/frontend/app/(app)/(preview)/blog/[slug]/page';
import { GUIDE_BODIES } from './guides.bodies';
import { GUIDES, HELD_GUIDES, guideJsonLd, guidesState, shownGuides } from './guides';
import { LegalLinks } from '@gitroom/frontend/components/postonce/legal/legal.page';
import { GuidePage, GuidesIndex } from './guides.page';

const setting = (value?: string) => {
  if (value === undefined) vi.stubEnv('POSTONCE_GUIDES', '');
  else vi.stubEnv('POSTONCE_GUIDES', value);
};
const held = HELD_GUIDES[0];
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const at = (slug: string) => ({ params: Promise.resolve({ slug }) });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('D-188 the guides stay off until the owner says they may be public', () => {
  it('D-188 off unless the setting says otherwise', () => {
    setting();
    expect(guidesState()).toBe('off');
    expect(shownGuides()).toEqual([]);
    setting('yes');
    expect(guidesState()).toBe('off');
  });

  it('D-188 off: the index and every guide answer not found', async () => {
    setting();
    expect(() => BlogIndex()).toThrow('NOT_FOUND');
    await expect(BlogGuide(at(GUIDES[0].slug))).rejects.toThrow('NOT_FOUND');
  });

  it('D-188 off: the sitemap and the landing page do not mention them', async () => {
    setting();
    expect(sitemap().map((entry) => entry.url).join(' ')).not.toContain('/blog');
    expect(renderToStaticMarkup(await Landing())).not.toContain('href="/blog"');
  });

  it('D-188 on: every guide but the held one; all: the held one too', () => {
    setting('true');
    expect(shownGuides()).toHaveLength(GUIDES.length - HELD_GUIDES.length);
    expect(shownGuides().map((guide) => guide.slug)).not.toContain(held);
    setting('all');
    expect(shownGuides()).toHaveLength(GUIDES.length);
  });

  it('D-188 a held guide answers not found until it is released, and so does an address no guide has', async () => {
    setting('true');
    await expect(BlogGuide(at(held))).rejects.toThrow('NOT_FOUND');
    await expect(BlogGuide(at('no-such-guide'))).rejects.toThrow('NOT_FOUND');
    setting('all');
    expect(renderToStaticMarkup(await BlogGuide(at(held)))).toContain('<h1');
  });
});

describe('D-188 the list of guides', () => {
  it('D-188 twenty guides, each with its words, and no words without a guide', () => {
    expect(GUIDES).toHaveLength(20);
    expect(Object.keys(GUIDE_BODIES).sort()).toEqual(GUIDES.map((guide) => guide.slug).sort());
    for (const guide of GUIDES) {
      expect(GUIDE_BODIES[guide.slug].length, guide.slug).toBeGreaterThan(3000);
    }
  });

  it('D-188 the pillar guide comes first and every held guide exists', () => {
    expect(GUIDES[0].role).toBe('pillar');
    for (const slug of HELD_GUIDES) expect(GUIDES.map((guide) => guide.slug)).toContain(slug);
  });

  it('D-161 a day is a plain date, never one that has not come, and never before the guide was first written', () => {
    for (const guide of GUIDES) {
      expect(guide.updated, guide.slug).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Date.parse(`${guide.updated}T00:00:00Z`), guide.slug).toBeLessThanOrEqual(Date.now());
      expect(guide.updated >= guide.published, guide.slug).toBe(true);
    }
  });
});

describe('D-188 the words of the guides', () => {
  const all = GUIDES.map((guide) => ({
    slug: guide.slug,
    words: `${guide.title} ${guide.description} ${text(GUIDE_BODIES[guide.slug])}`,
  }));

  it('D-188 no long dashes, no emoji and never the old name', () => {
    for (const { slug, words } of all) {
      expect(`${words} ${GUIDE_BODIES[slug]}`, slug).not.toMatch(/[\u2013\u2014]|&[mn]dash;/);
      expect(words, slug).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(words, slug).not.toMatch(/postonce/i);
    }
  });

  it('D-188 every guide has its headings and one only top heading, which the page writes', () => {
    for (const guide of GUIDES) {
      expect(GUIDE_BODIES[guide.slug], guide.slug).not.toContain('<h1');
      expect(GUIDE_BODIES[guide.slug], guide.slug).toContain('<h2>');
    }
  });

  it('D-151 no guide says that nothing works once a platform is proven on the live site', () => {
    expect(PROVEN_ON_LIVE.length).toBeGreaterThan(0);
    for (const { slug, words } of all) {
      expect(words, slug).not.toMatch(/no platform is switched on|none is switched on|none of them works|no real post has gone out through it/i);
    }
  });

  // The product sections are written for this state. When it changes, change
  // the product section and the day of every guide, then this list.
  it('D-151 the guides were written for the platforms proven today: Mastodon and no other', () => {
    expect(PROVEN_ON_LIVE.map((entry) => entry.platform)).toEqual(['mastodon']);
  });

  it('D-151 the only platforms a guide calls working are the ones proven on the live site', () => {
    const proven = PROVEN_ON_LIVE.map((entry) => entry.platform);
    const unproven = ['bluesky', 'x', 'linkedin', 'telegram', 'tiktok', ...LIVE_PLATFORMS].filter(
      (platform) => !proven.includes(platform as never)
    );
    for (const { slug, words } of all) {
      for (const sentence of words.split(/(?<=[.?!])\s+/)) {
        if (!/works today|works so far/i.test(sentence)) continue;
        for (const platform of unproven) {
          const name = platform === 'x' ? /\bX\b/ : new RegExp(platform, 'i');
          expect(name.test(sentence), `${slug}: ${sentence}`).toBe(false);
        }
        expect(sentence, slug).toMatch(/Mastodon|home page/);
      }
    }
  });

  it('D-151 no guide says we do not support or have not announced a platform that is built', () => {
    for (const { slug, words } of all) {
      // what stands right behind "not support" or "not announced", and right before "is not supported"
      const refused = [
        ...[...words.matchAll(/not (?:support|announced) ([^.,;"]*)/gi)].map((m) => m[1]),
        ...[...words.matchAll(/([^.,;"]{0,60}) (?:is|are) not supported/gi)].map((m) => m[1]),
      ];
      for (const platform of LIVE_PLATFORMS) {
        const name = platform === 'x' ? /\bX\b/ : new RegExp(platform, 'i');
        expect(refused.filter((part) => name.test(part)), slug).toEqual([]);
      }
    }
  });

  it('D-188 no guide offers a price, a free plan, a trial or a sign-up for us, and each says accounts are not open', () => {
    for (const { slug, words } of all) {
      expect(words, slug).toMatch(/New accounts are not open yet/);
      expect(words, slug).not.toMatch(/sign up (for|to) Be Everywhere|Be Everywhere (is free|costs|has a free)/i);
    }
  });

  it('D-188 the warning of LinkedIn about automation tools stays in the guides that carry it', () => {
    const carrying = all.filter(({ words }) => /use of an automation tool/.test(words));
    expect(carrying.length).toBeGreaterThanOrEqual(5);
  });
});

describe('D-188 one guide as a page', () => {
  const guide = GUIDES[0];
  const page = () => renderToStaticMarkup(<GuidePage guide={guide} />);

  it('D-188 one top heading with the title, the byline and the day the words changed', () => {
    setting('true');
    const html = page();
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain(`>${guide.title}</h1>`);
    expect(html).toContain(`By ${BRAND.name}`);
    expect(html).toContain(`<time dateTime="${guide.updated}"`);
  });

  it('D-188 the words are in the first answer of the server, in English, left to right', () => {
    setting('true');
    const html = page();
    expect(html).toMatch(/lang="en"/);
    expect(html).toMatch(/dir="ltr"/);
    expect(text(html)).toContain(text(GUIDE_BODIES[guide.slug]).slice(0, 200).trim());
  });

  it('D-188 carries what search engines read about it, as data that cannot close its own tag', () => {
    setting('true');
    const data = page().match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(data).not.toBeNull();
    const graph = JSON.parse(data![1])['@graph'];
    expect(graph[0]).toMatchObject({
      '@type': 'BlogPosting',
      headline: guide.title,
      dateModified: guide.updated,
      url: `${BRAND.url}/blog/${guide.slug}`,
    });
    expect(graph[1]['@type']).toBe('BreadcrumbList');
    expect(guideJsonLd(guide)['@graph']).toHaveLength(2);
    expect(renderToStaticMarkup(<GuidePage guide={{ ...guide, title: '</script><b>' }} />).match(/<\/script>/g)).toHaveLength(1);
  });

  it('D-188 links to every other guide that is shown, by its title, and not to itself', () => {
    setting('true');
    const more = page().split('More guides')[1];
    for (const other of shownGuides()) {
      if (other.slug === guide.slug) expect(more).not.toContain(`href="/blog/${other.slug}"`);
      else expect(more).toContain(`<a href="/blog/${other.slug}" class="min-h-[44px] inline-flex items-center underline">${other.title.replace(/'/g, '&#x27;')}</a>`);
    }
    expect(more).not.toContain(held);
  });

  it('D-188 a guide that is held is not named in the other guides, so no link answers not found', () => {
    const linking = GUIDES.filter((entry) => GUIDE_BODIES[entry.slug].includes(`/blog/${held}"`));
    expect(linking).toHaveLength(3);
    for (const entry of linking) {
      setting('true');
      const html = renderToStaticMarkup(<GuidePage guide={entry} />);
      expect(html, entry.slug).not.toContain(held);
      expect(text(html), entry.slug).not.toContain('what not to post on social media');
      setting('all');
      expect(renderToStaticMarkup(<GuidePage guide={entry} />), entry.slug).toContain(`/blog/${held}`);
    }
  });

  it('D-188 every link from one guide to another leads to a guide that exists', () => {
    for (const entry of GUIDES) {
      for (const [, slug] of GUIDE_BODIES[entry.slug].matchAll(/beeverywhere\.org\/blog\/([a-z0-9-]+)/g)) {
        expect(GUIDES.map((guide) => guide.slug), `${entry.slug} links to ${slug}`).toContain(slug);
      }
    }
  });

  it('D-188 its own address, title and description for search engines and link cards', async () => {
    setting('true');
    const meta = await pageMetadata(at(guide.slug));
    expect(meta.title).toBe(`${guide.title} | ${BRAND.name}`);
    expect(meta.description).toBe(guide.description);
    expect(meta.alternates).toEqual({ canonical: `/blog/${guide.slug}` });
    expect(meta.openGraph).toMatchObject({ type: 'article', url: `/blog/${guide.slug}` });
    expect(JSON.stringify(meta.openGraph)).toContain(BRAND.shareImage);
    expect(meta.robots).toBeUndefined();
    setting();
    expect(await pageMetadata(at(guide.slug))).toEqual({});
  });
});

describe('D-188 the index of the guides', () => {
  it('D-188 lists every shown guide with its title, description and day, the pillar first', () => {
    setting('true');
    const html = renderToStaticMarkup(<GuidesIndex />);
    expect(html.match(/<h1/g)).toHaveLength(1);
    for (const guide of shownGuides()) {
      expect(html).toContain(`href="/blog/${guide.slug}"`);
      expect(text(html)).toContain(guide.description.replace(/'/g, '&#x27;'));
      expect(html).toContain(`dateTime="${guide.updated}"`);
    }
    expect(html.indexOf(`/blog/${GUIDES[0].slug}"`)).toBeLessThan(html.indexOf(`/blog/${GUIDES[1].slug}"`));
    expect(html).not.toContain(held);
    expect(indexMetadata().alternates).toEqual({ canonical: '/blog' });
  });

  it('D-188 on: the sitemap lists the index and each shown guide with the day its words changed', () => {
    setting('true');
    const entries = sitemap();
    const index = entries.find((entry) => entry.url === `${BRAND.url}/blog`);
    expect(index?.lastModified).toBe([...shownGuides().map((guide) => guide.updated)].sort().pop());
    for (const guide of shownGuides()) {
      expect(entries).toContainEqual({ url: `${BRAND.url}/blog/${guide.slug}`, lastModified: guide.updated });
    }
    expect(entries.map((entry) => entry.url).join(' ')).not.toContain(held);
  });

  it('D-188 on: the landing page and the links under the legal and sign-in pages lead to the guides, off: they do not', async () => {
    setting('true');
    expect(renderToStaticMarkup(await Landing())).toContain('href="/blog"');
    expect(renderToStaticMarkup(<LegalLinks />)).toContain('href="/blog"');
    setting();
    expect(renderToStaticMarkup(<LegalLinks />)).not.toContain('href="/blog"');
  });
});

// The product sections of the guides describe today: no new accounts, and
// you write every version yourself. The day sign-up opens or the AI that
// drafts versions is switched on, those sentences are stale. Rewrite them in
// the guides first, then change this test (D-189).
describe('D-189 what the guides say about the product is pinned to its state today', () => {
  it('D-189 every guide says new accounts are not open, and these say you write each version yourself', () => {
    for (const guide of GUIDES) expect(`${guide.slug}: ${GUIDE_BODIES[guide.slug]}`).toMatch(/not open yet/);
    const writesItself = GUIDES.filter((guide) => /write each (version|one) yourself/i.test(GUIDE_BODIES[guide.slug])).map((guide) => guide.slug);
    expect(writesItself.sort()).toEqual([
      'free-social-media-scheduling-tools',
      'how-to-post-to-all-social-media-at-once',
      'how-to-write-a-linkedin-post',
      'what-is-a-telegram-channel',
      'what-is-bluesky',
    ]);
  });

  it('D-189 no guide counts the other platforms, because the home page count changes', () => {
    for (const guide of GUIDES) expect(`${guide.slug}: ${GUIDE_BODIES[guide.slug]}`).not.toMatch(/(two|three|four|five) other platforms/);
  });
});
