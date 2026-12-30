import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

// The guides at /blog (D-188). They stay off (404) until the owner says they
// may be public. A runtime setting, like the legal pages (D-062), so turning
// them on needs no build: POSTONCE_GUIDES=true shows every guide that is not
// held, =all shows the held ones too.
export interface Guide {
  slug: string;
  title: string;
  description: string;
  // the pillar is listed first
  role: 'pillar' | 'spoke';
  published: string;
  // the day its words last changed, never the day of a release
  updated: string;
}

export const GUIDES: Guide[] = [
  {
    slug: 'how-to-post-to-all-social-media-at-once',
    title: 'How to Post to All Social Media at Once (3 Ways)',
    description:
      'You can post to all social media at once with platform cross-posting switches, a scheduler or by hand. See what each costs and why one post rarely fits.',
    role: 'pillar',
    published: '2026-12-25',
    updated: '2026-12-30',
  },
  {
    slug: 'best-time-to-post-on-linkedin',
    title: 'Best Time to Post on LinkedIn: Five Studies Compared',
    description:
      'No best time to post on LinkedIn is proven. Five studies side by side, every window for every day, who sells scheduling tools, and a fair first guess.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-25',
  },
  {
    slug: 'best-time-to-post-on-social-media',
    title: 'When Is the Best Time to Post on Social Media?',
    description:
      'No single best time is proven. Buffer, Sprout Social and Hootsuite name different hours. Check when your followers are active, then test two slots.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-30',
  },
  {
    slug: 'can-you-schedule-instagram-posts',
    title: 'Can You Schedule Instagram Posts? Yes, Two Free Ways',
    description:
      'Yes. Any public Instagram account can schedule up to 25 posts a day, 30 days ahead, in the app. For free story scheduling, or a computer, use Meta Business Suite.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-30',
  },
  {
    slug: 'does-scheduling-posts-affect-engagement',
    title: 'Does Scheduling Posts Affect Engagement? What Is Known',
    description:
      'No platform we checked says scheduling alone lowers engagement. LinkedIn staff and Instagram\'s head say it does not. LinkedIn warns about automation.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-28',
  },
  {
    slug: 'free-social-media-scheduling-tools',
    title: 'Best Free Social Media Scheduler? Free Tiers Compared',
    description:
      'There is no single best free social media scheduler. Compare four free plans, four tools that offer only a trial, and the open source options.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-28',
  },
  {
    slug: 'how-often-should-a-business-post-on-social-media',
    title: 'How Often Should a Business Post on Social Media?',
    description:
      'Start with 2 to 5 posts a week on each channel you can keep up. No number is proven, and most advice comes from firms that sell scheduling tools.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-27',
  },
  {
    slug: 'how-to-create-a-content-calendar',
    title: 'How to Create a Content Calendar for Social Media',
    description:
      'Make a table with one row per post and seven columns, put fixed dates in first, and plan a month ahead. Includes a sample to copy and Google Sheets steps.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-27',
  },
  {
    slug: 'how-to-create-a-social-media-schedule',
    title: 'How to Create a Social Media Schedule (With a Sample)',
    description:
      'Choose one or two channels, set a number you can keep up, give each day a type of post, write a week at once, then load it into free schedulers.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-30',
  },
  {
    slug: 'how-to-cross-post-from-facebook-to-instagram',
    title: 'How to Cross Post from Facebook to Instagram',
    description:
      'On a personal profile, tap Instagram below your name in the Facebook app. For a Facebook Page, use Meta Business Suite, which is free.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-30',
  },
  {
    slug: 'how-to-schedule-linkedin-posts',
    title: 'How to Schedule LinkedIn Posts: Profiles and Pages',
    description:
      'Start a post, click the Clock icon, pick a time, click Next, then Schedule. Steps for profiles and Pages, and where to find scheduled posts.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-27',
  },
  {
    slug: 'how-to-schedule-posts-on-x',
    title: 'How to Schedule Posts on X: Web, Phone and X Pro',
    description:
      'Click the calendar icon, pick a time, click Confirm, then Schedule. Steps for x.com, the phone apps and X Pro, and which features need a paid plan.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-25',
  },
  {
    slug: 'how-to-use-hashtags',
    title: 'How to Use Hashtags: The Limit on Each Network',
    description:
      'Use few, and only ones that fit the post. Instagram allows 5, Threads counts 1, X recommends 2 at most. A table for nine networks, steps and a checklist.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-30',
  },
  {
    slug: 'how-to-write-a-linkedin-post',
    title: 'How to Write a LinkedIn Post, With an Example',
    description:
      'Open with the useful line, tell one thing from your work, end with a real question. An example taken apart, plus how to tag people, companies and use bold.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-25',
  },
  {
    slug: 'how-to-write-a-social-media-post',
    title: 'How to Write a Social Media Post, With Every Limit',
    description:
      'One idea, the point first, plain words, one action. Five steps, a before and after, and the limits for X, Bluesky, Mastodon, LinkedIn and Telegram.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-27',
  },
  {
    slug: 'is-cross-posting-bad',
    title: 'Is Cross Posting Bad? What the Platforms Themselves Say',
    description:
      'Cross posting is sharing one piece of content on several platforms. Reusing the idea is fine. Pasting an identical post everywhere is where problems start.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-27',
  },
  {
    slug: 'what-is-a-social-media-scheduler',
    title: 'What Is a Social Media Scheduler? What It Does and Doesn\'t',
    description:
      'A social media scheduler is a tool that publishes posts at a time you set. Seven platforms have a free one built in. See what each can schedule.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-27',
  },
  {
    slug: 'what-is-a-telegram-channel',
    title: 'What Is a Telegram Channel, and How Do You Start One?',
    description:
      'A one-way feed where admins post and any number of subscribers read. How it differs from a group, how to make one, and how to grow it without spamming.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-28',
  },
  {
    slug: 'what-is-bluesky',
    title: 'What Is Bluesky? Who Runs It and How It Works',
    description:
      'Bluesky is a free social network for short public posts, with over 44 million users in May 2026. Who runs and funds it, usernames, moderation and feeds.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-28',
  },
  {
    slug: 'what-not-to-post-on-social-media',
    title: 'What Not to Post on Social Media: A Business Checklist',
    description:
      'Hidden adverts, fake reviews, unproven claims, borrowed pictures, people who were not told, and secrets. The US and UK rules, with a six-question check.',
    role: 'spoke',
    published: '2026-12-25',
    updated: '2026-12-27',
  },
];

// Held for the owner to read first: it sets out advertising, copyright and
// privacy rules of two countries.
export const HELD_GUIDES = ['what-not-to-post-on-social-media'];

export const guidesState = (): 'off' | 'on' | 'all' => {
  const setting = process.env.POSTONCE_GUIDES;
  return setting === 'all' ? 'all' : setting === 'true' ? 'on' : 'off';
};

export const guidesOn = () => guidesState() !== 'off';

export const shownGuides = (): Guide[] => {
  const state = guidesState();
  if (state === 'off') return [];
  return state === 'all'
    ? GUIDES
    : GUIDES.filter((guide) => !HELD_GUIDES.includes(guide.slug));
};

export const findGuide = (slug: string) =>
  shownGuides().find((guide) => guide.slug === slug);

export const GUIDES_PATH = '/blog';
export const guidePath = (slug: string) => `${GUIDES_PATH}/${slug}`;

// the day the newest words on the index are from
export const guidesUpdated = () =>
  shownGuides()
    .map((guide) => guide.updated)
    .sort()
    .pop();

export const GUIDES_TITLE = `${BRAND.name} guides`;
export const GUIDES_DESCRIPTION = `Plain answers to common questions about posting and scheduling on social media, from ${BRAND.name}.`;

const shared = (title: string, description: string, path: string): Metadata => ({
  metadataBase: new URL(BRAND.url),
  title,
  description,
  alternates: { canonical: path },
  twitter: {
    card: 'summary_large_image',
    title,
    description,
    images: [BRAND.shareImage],
  },
});

const shareImages = [
  { url: BRAND.shareImage, width: 1200, height: 630, alt: BRAND.tagline },
];

export const guidesMetadata = (): Metadata => ({
  ...shared(GUIDES_TITLE, GUIDES_DESCRIPTION, GUIDES_PATH),
  openGraph: {
    type: 'website',
    url: GUIDES_PATH,
    siteName: BRAND.name,
    title: GUIDES_TITLE,
    description: GUIDES_DESCRIPTION,
    images: shareImages,
  },
});

export const guideMetadata = (guide: Guide): Metadata => ({
  ...shared(`${guide.title} | ${BRAND.name}`, guide.description, guidePath(guide.slug)),
  openGraph: {
    type: 'article',
    url: guidePath(guide.slug),
    siteName: BRAND.name,
    title: guide.title,
    description: guide.description,
    publishedTime: guide.published,
    modifiedTime: guide.updated,
    images: shareImages,
  },
});

// What search engines read about one guide: the article and where it sits
export const guideJsonLd = (guide: Guide) => {
  const url = `${BRAND.url}${guidePath(guide.slug)}`;
  const organisation = {
    '@type': 'Organization',
    name: BRAND.name,
    url: `${BRAND.url}/`,
  };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BlogPosting',
        '@id': `${url}#article`,
        headline: guide.title,
        description: guide.description,
        datePublished: guide.published,
        dateModified: guide.updated,
        inLanguage: 'en',
        mainEntityOfPage: url,
        url,
        author: organisation,
        // the same organisation the landing page describes (D-161)
        publisher: { '@id': `${BRAND.url}/#organization` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${BRAND.url}/` },
          { '@type': 'ListItem', position: 2, name: 'Guides', item: `${BRAND.url}${GUIDES_PATH}` },
          { '@type': 'ListItem', position: 3, name: guide.title, item: url },
        ],
      },
    ],
  };
};
