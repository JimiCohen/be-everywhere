import type { FormatId } from '../../profiles/profile.schema';
import type { Intent, MediaInfo, VariantInput } from '../../validators/types';

/**
 * Golden set for the caption engine (NEXT step 5). Ten master posts written to exercise the
 * hard parts: numbers, quotes, links, handles, hashtags, line breaks, emoji, the owner's voice
 * rules. They are test inputs, not the owner's posts; the owner's real posts are added to reach
 * the 20+ the plan asks for.
 */
export interface GoldenCase {
  id: string;
  masterCaption: string;
  link?: string;
  intent: Intent;
  brandFacts: string[];
  /** what this case is here to test */
  tests: string;
}

export const GOLDEN_CASES: GoldenCase[] = [
  {
    id: 'g01',
    intent: 'value_first',
    brandFacts: [],
    tests: 'short value-first post, no link',
    masterCaption: 'Spent the morning planting trees with our volunteers. Muddy boots, full hearts. 64 saplings in the ground before lunch.',
  },
  {
    id: 'g02',
    intent: 'ask',
    link: 'https://example.org/donate',
    brandFacts: ['Example Org is a registered nonprofit.'],
    tests: 'ask post with a donate link (link fee, link placement)',
    masterCaption: 'We are 300 trees short of our spring goal. Every $5 plants one tree. If you can chip in, the link is below. Thank you!',
  },
  {
    id: 'g03',
    intent: 'value_first',
    brandFacts: [],
    tests: 'number-heavy: thousands separators, percent, decimals',
    masterCaption:
      'Our 2026 numbers are in.\n\n12,480 trees planted\n87% survival after the first dry season\n3.2 tonnes of CO2 captured so far\n41 schools took part\n\nThank you to everyone who showed up.',
  },
  {
    id: 'g04',
    intent: 'value_first',
    brandFacts: [],
    tests: 'quote from a named person: must stay word for word',
    masterCaption:
      'Grace Mwangi has led our nursery for six years. When I asked her what keeps her going, she said: "A seedling does not care how tired you are. It just needs you to show up." I think about that a lot.',
  },
  {
    id: 'g05',
    intent: 'value_first',
    brandFacts: [],
    tests: 'handle and hashtags in the master: no foreign handles, no pasted hashtag block',
    masterCaption: 'Huge thanks to @greenroots_ke for lending us 20 shovels this weekend. Community makes this work. #reforestation #kenya #volunteering',
  },
  {
    id: 'g06',
    intent: 'value_first',
    brandFacts: [],
    tests: 'long story with line breaks (TikTok drops them, folds differ)',
    masterCaption:
      'Three years ago this hillside was bare.\n\nWe started with one plot and a borrowed water tank. The first season, half the seedlings died. We almost stopped.\n\nInstead we asked the farmers who live there what grows. They pointed us to native species we had never heard of.\n\nToday the hillside is green. Birds are back. The farmers sell fruit from trees they planted with us.\n\nListen first. Plant second.',
  },
  {
    id: 'g07',
    intent: 'value_first',
    brandFacts: [],
    tests: 'emoji-heavy (Threads emoji bytes, X weighting)',
    masterCaption: '🌱 Day 1: seeds in\n🌿 Day 30: first leaves\n🌳 Day 365: taller than me\n\nPatience is the whole job 😅',
  },
  {
    id: 'g08',
    intent: 'ask',
    link: 'https://example.org/events/planting-day',
    brandFacts: [],
    tests: 'event: date, time and place must not drift',
    masterCaption:
      'Planting day is on Saturday 14 March, 9am to 1pm, at Karura Forest gate B. Bring water and a hat. Tools are on us. Sign up so we know how many saplings to bring.',
  },
  {
    id: 'g09',
    intent: 'value_first',
    brandFacts: [],
    tests: 'owner wording "Record Breaker" must survive; "Record Holder" never appears',
    masterCaption: 'Officially a Record Breaker! 10,000 trees planted in a single day by our team and 500 volunteers. Still processing this one.',
  },
  {
    id: 'g10',
    intent: 'value_first',
    link: 'https://example.org/report-2026',
    brandFacts: [],
    tests: 'em dash and a mid-text link in the master: variants must drop the dash and keep the link exact',
    masterCaption:
      'Our yearly report is out — 40 pages on what worked, what failed and what we are changing. Read it here https://example.org/report-2026 and tell me what you think.',
  },
];

/** Tier 1: the platforms with an official-docs profile and a playbook (Phase 1). LinkedIn pages share the LinkedIn playbook. */
export const TIER_1 = ['x', 'linkedin', 'instagram', 'facebook', 'threads', 'tiktok', 'youtube', 'bluesky', 'pinterest'] as const;

export interface GoldenTarget {
  format: FormatId;
  media: MediaInfo[];
  options: VariantInput['options'];
  /** owner-set fields; a `{link}` value is filled from the case */
  ownerFields: Record<string, string>;
}

const photo = (width: number, height: number): MediaInfo => ({
  kind: 'image',
  mime: 'image/jpeg',
  bytes: 900_000,
  width,
  height,
  altText: 'Volunteers planting young trees on a hillside',
  fileName: 'volunteers-planting-trees.jpg',
});
const vertical: MediaInfo = {
  kind: 'video',
  mime: 'video/mp4',
  bytes: 40_000_000,
  width: 1080,
  height: 1920,
  durationSec: 30,
  fps: 30,
  videoCodec: 'h264',
  audioCodec: 'aac',
  audioCleared: true,
  fileName: 'planting-day.mp4',
};

export const GOLDEN_TARGETS: Record<(typeof TIER_1)[number], GoldenTarget> = {
  x: { format: 'text', media: [], options: {}, ownerFields: {} },
  linkedin: { format: 'text', media: [], options: {}, ownerFields: {} },
  instagram: { format: 'image', media: [photo(1080, 1350)], options: { accountType: 'business' }, ownerFields: {} },
  facebook: { format: 'text', media: [], options: {}, ownerFields: {} },
  threads: { format: 'text', media: [], options: {}, ownerFields: {} },
  tiktok: { format: 'video', media: [vertical], options: {}, ownerFields: {} },
  youtube: { format: 'short', media: [vertical], options: {}, ownerFields: {} },
  bluesky: { format: 'text', media: [], options: {}, ownerFields: {} },
  pinterest: { format: 'pin', media: [photo(1000, 1500)], options: {}, ownerFields: { board_id: 'golden-dry-run', link: '{link}' } },
};
