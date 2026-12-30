import { describe, expect, it } from 'vitest';
import { validateVariant, estimatePostCostUsd } from './validate';
import { contentHash } from './normalize';
import { getProfile } from '../profiles';
import { ctxFor, jpeg, mp4, s, testProfile, variant } from './test-helpers';
import type { ValidationReport } from './types';

const ids = (r: ValidationReport, severity?: string) =>
  r.issues.filter((i) => !severity || i.severity === severity).map((i) => i.ruleId);

// ---------- Document B deterministic check table ----------

describe('X (Doc B: ad hashtag blocker, link cost gate)', () => {
  const x = testProfile('x', {
    caption: { counting: s('x-weighted' as const), maxLength: s(280) },
    pricingUsd: { post: s(0.015), postWithUrl: s(0.2) },
  });

  it('X-5 blocks any hashtag on a paid X post', () => {
    const r = validateVariant(variant('x', { caption: 'New trees #climate', options: { paid: true } }), ctxFor(x));
    expect(ids(r, 'block')).toContain('X-5');
  });

  it('X-7 needs confirmation, with the price, when an X post contains a URL', () => {
    const r = validateVariant(variant('x', { caption: 'Read it https://treegens.org' }), ctxFor(x));
    const issue = r.issues.find((i) => i.ruleId === 'X-7');
    expect(issue?.severity).toBe('confirm');
    expect(issue?.message).toContain('0.20');
  });

  it('X-7 counts a URL in a thread reply too', () => {
    const r = validateVariant(
      variant('x', { caption: 'No link here', fields: { reply_1: 'https://treegens.org' } }),
      ctxFor(x),
    );
    expect(ids(r, 'confirm')).toContain('X-7');
  });

  it('X-7 passes once the owner approved the link price', () => {
    const r = validateVariant(
      variant('x', { caption: 'Read it https://treegens.org', options: { linkFeeApproved: true } }),
      ctxFor(x),
    );
    expect(ids(r)).not.toContain('X-7');
    expect(estimatePostCostUsd(r.variant, x)).toBeCloseTo(0.2);
  });

  it('D-205 each picture with a description costs its own request, a picture without one costs nothing more', () => {
    const real = getProfile('x')!;
    const v = variant('x', { format: 'image', media: [jpeg({ altText: 'A tree' }), jpeg({ altText: '' }), jpeg({ altText: 'Two trees' })] });
    expect(estimatePostCostUsd(v, real)).toBeCloseTo(0.015 + 2 * 0.005);
  });

  it('D-205 a description longer than the platform takes is stopped, not cut', () => {
    const r = validateVariant(variant('x', { format: 'image', media: [jpeg({ altText: 'a'.repeat(1001) })] }), ctxFor(getProfile('x')!));
    expect(r.issues.map((i) => i.message)).toContainEqual(expect.stringContaining('The description of this picture has 1001 characters; X (Twitter) allows 1000.'));
    expect(r.variant.media[0].altText).toHaveLength(1001);
  });

  it('D-205 says when the description of a video is not sent, and lets the post go', () => {
    for (const platform of ['x', 'linkedin', 'youtube'] as const) {
      const said = (altText: string) => validateVariant(variant(platform, { format: 'video', media: [mp4({ altText, fps: 30 })] }), ctxFor(getProfile(platform)!)).issues.filter((i) => /description of this video is not sent/.test(i.message));
      expect(said('People planting').map((i) => i.severity)).toEqual(['warn']);
      expect(said('')).toEqual([]);
    }
  });

  it('X-1 blocks 281 weighted characters and never truncates (AR-0.2)', () => {
    const caption = 'a'.repeat(281);
    const r = validateVariant(variant('x', { caption }), ctxFor(x));
    expect(ids(r, 'block')).toContain('X-1');
    expect(r.variant.caption).toBe(caption);
  });

  it('X-4 flags organic hashtags by default and can be switched off', () => {
    const v = variant('x', { caption: 'Planting today #trees' });
    expect(ids(validateVariant(v, ctxFor(x)))).toContain('X-4');
    expect(ids(validateVariant(v, ctxFor(x, { overrides: { 'X-4': false } })))).not.toContain('X-4');
  });
});

describe('Instagram (Doc B: API media gate)', () => {
  const ig = testProfile('instagram', {
    hashtags: { max: s(5) },
    formats: {
      image: {
        kind: 'images',
        maxItems: s(1),
        images: { mimeTypes: s(['image/jpeg']), maxBytes: s(8_000_000), aspectMin: s(0.8), aspectMax: s(1.91) },
      },
    },
  });
  const post = (m = jpeg(), caption = 'Our first grove.') =>
    validateVariant(variant('instagram', { format: 'image', caption, media: [m] }), ctxFor(ig));

  it('IG-F-image accepts a 4:5 JPEG under 8 MB', () => {
    expect(post().ok).toBe(true);
  });
  it('IG-F-image blocks PNG', () => {
    expect(ids(post(jpeg({ mime: 'image/png' })), 'block')).toContain('IG-F-image');
  });
  it('IG-F-image blocks 3:4 (taller than 4:5)', () => {
    expect(ids(post(jpeg({ width: 1080, height: 1440 })), 'block')).toContain('IG-F-image');
  });
  it('IG-F-image blocks files over 8 MB', () => {
    expect(ids(post(jpeg({ bytes: 8_000_001 })), 'block')).toContain('IG-F-image');
  });
  it('IG-4 blocks a sixth hashtag', () => {
    expect(ids(post(jpeg(), 'Grove #a #b #c #d #e #f'), 'block')).toContain('IG-4');
  });
  it('ALL-3 allows "link in bio" on Instagram only', () => {
    expect(ids(post(jpeg(), 'Full story, link in bio.'))).not.toContain('ALL-3');
  });
});

describe('LinkedIn (Doc B: mobile fold check)', () => {
  const li = testProfile('linkedin', {
    caption: { counting: s('utf16' as const), maxLength: s(3000), foldChars: s(140), foldLines: s(3) },
  });

  it('ALL-7 warns when the opening line runs past the 140-character fold', () => {
    const r = validateVariant(variant('linkedin', { caption: 'I '.repeat(80) + '\n\nRest' }), ctxFor(li));
    expect(ids(r, 'warn')).toContain('ALL-7');
  });
  it('ALL-7 counts blank lines toward the 3-line fold', () => {
    const r = validateVariant(variant('linkedin', { caption: 'Short.\n\n\n\nThe point.' }), ctxFor(li));
    expect(ids(r, 'warn')).toContain('ALL-7');
  });
  it('ALL-7 passes a hook that fits above the fold', () => {
    const r = validateVariant(variant('linkedin', { caption: 'I planted 1,000 trees.\nHere is what broke.\n\nLong body...' }), ctxFor(li));
    expect(ids(r)).not.toContain('ALL-7');
  });
  it('LI-5 warns at three hashtags', () => {
    const r = validateVariant(variant('linkedin', { caption: 'Trees. #a #b #c' }), ctxFor(li));
    expect(ids(r, 'warn')).toContain('LI-5');
  });
  it('LI-8 warns on engagement bait', () => {
    const r = validateVariant(variant('linkedin', { caption: 'Trees matter. Agree?' }), ctxFor(li));
    expect(ids(r, 'warn')).toContain('LI-8');
  });
});

describe('Facebook (Doc B: link router)', () => {
  const fb = testProfile('facebook', { fields: { first_comment: { counting: s('utf16' as const), maxLength: s(8000) } } });

  it('FB-4 moves the link to the first comment on a non-verified Page and says so', () => {
    const r = validateVariant(variant('facebook', { caption: 'We planted 500 trees https://treegens.org today' }), ctxFor(fb));
    expect(r.variant.caption).not.toContain('https://');
    expect(r.variant.fields.first_comment).toContain('https://treegens.org');
    expect(r.changes.map((c) => c.ruleId)).toContain('FB-4');
  });
  it('FB-4 leaves the link alone on a verified Page', () => {
    const r = validateVariant(
      variant('facebook', { caption: 'See https://treegens.org', options: { pageVerified: true } }),
      ctxFor(fb),
    );
    expect(r.variant.caption).toContain('https://treegens.org');
  });
});

describe('D-203 when only the caption is sent', () => {
  const options = { captionOnly: true };
  const only = (platform: string, caption: string) => validateVariant(variant(platform, { caption, options }), ctxFor(testProfile(platform)));

  it('FB-4 a link stays in the text, with a warning and without a change', () => {
    const r = only('facebook', 'We planted 500 trees https://treegens.org today');
    expect(r.changes).toEqual([]);
    expect(r.issues.filter((i) => i.ruleId === 'FB-4').map((i) => i.severity)).toEqual(['warn']);
  });
  it('TH-3 one hashtag is the topic and stays; a second one has to go, by hand', () => {
    expect(only('threads', 'Trees are back #Trees').issues.filter((i) => i.ruleId === 'TH-3')).toEqual([]);
    const r = validateVariant(variant('threads', { caption: 'Trees are back #Trees #Climate', options }), ctxFor(getProfile('threads')!));
    expect(r.changes).toEqual([]);
    expect(r.issues.filter((i) => i.severity === 'block').map((i) => i.message)).toEqual(['2 hashtags; Threads allows 1.']);
  });
});

describe('Threads (Doc B: topic tag guard)', () => {
  const th = testProfile('threads', { caption: { counting: s('emoji-bytes' as const), maxLength: s(500) }, hashtags: { maxLength: s(50) } });

  it('TH-3 keeps one topic tag, removes extra hashtags and records it (AR-0.2)', () => {
    const r = validateVariant(variant('threads', { caption: 'trees are back #Trees #Climate', fields: { topic_tag: 'Trees' } }), ctxFor(th));
    expect(r.variant.caption).not.toMatch(/#Climate/);
    expect(r.changes.some((c) => c.ruleId === 'TH-3')).toBe(true);
  });
  it('TH-3 blocks a topic tag with a space or over 50 characters', () => {
    expect(ids(validateVariant(variant('threads', { fields: { topic_tag: 'Creator Economy' } }), ctxFor(th)), 'block')).toContain('TH-3');
    expect(ids(validateVariant(variant('threads', { fields: { topic_tag: 'a'.repeat(51) } }), ctxFor(th)), 'block')).toContain('TH-3');
  });
  it('TH-1 blocks 501 characters', () => {
    expect(ids(validateVariant(variant('threads', { caption: 'a'.repeat(501) }), ctxFor(th)), 'block')).toContain('TH-1');
  });
});

describe('Bluesky (Doc B: grapheme and byte check)', () => {
  const bs = testProfile('bluesky', {
    caption: { counting: s('graphemes' as const), maxLength: s(300), maxBytes: s(3000) },
    formats: { text: { kind: 'text' }, image: { kind: 'images', maxItems: s(4), images: { mimeTypes: s(['image/jpeg']) } } },
  });

  it('BS-1 allows 300 emoji (300 graphemes, 1200 bytes)', () => {
    expect(validateVariant(variant('bluesky', { caption: '🌳'.repeat(300) }), ctxFor(bs)).ok).toBe(true);
  });
  it('BS-1 blocks 301 graphemes', () => {
    expect(ids(validateVariant(variant('bluesky', { caption: 'a'.repeat(301) }), ctxFor(bs)), 'block')).toContain('BS-1');
  });
  it('BS-1 blocks text over 3000 bytes even under 300 graphemes', () => {
    const heavy = '👨‍👩‍👧‍👦'.repeat(200); // 200 graphemes, 5000 bytes
    expect(ids(validateVariant(variant('bluesky', { caption: heavy }), ctxFor(bs)), 'block')).toContain('BS-1');
  });
  it('BS-5 warns when an image has no alt text', () => {
    const r = validateVariant(variant('bluesky', { format: 'image', media: [jpeg({ altText: '' })] }), ctxFor(bs));
    expect(ids(r, 'warn')).toContain('BS-5');
  });
});

describe('TikTok (Doc B: newline and watermark gate)', () => {
  const tt = testProfile('tiktok', {
    caption: { counting: s('utf16' as const), maxLength: s(2200), newlinesPreserved: s(false) },
  });

  it('TT-2 collapses newlines and records the change (AR-0.2)', () => {
    const r = validateVariant(variant('tiktok', { format: 'video', caption: 'Line one\n\nLine two #trees', media: [mp4()] }), ctxFor(tt));
    expect(r.variant.caption).toBe('Line one Line two #trees');
    expect(r.changes.map((c) => c.ruleId)).toContain('TT-2');
  });
  it('ALL-2 blocks a video with another app\'s watermark', () => {
    const r = validateVariant(variant('tiktok', { format: 'video', media: [mp4({ watermarkDetected: true })] }), ctxFor(tt));
    expect(ids(r, 'block')).toContain('ALL-2');
  });
});

describe('YouTube Shorts (Doc B: audio guard)', () => {
  const yt = testProfile('youtube', {
    formats: { short: { kind: 'video', video: { containers: s(['video/mp4']), maxDurationSec: s(180) } } },
  });
  const short = (over = {}) =>
    validateVariant(variant('youtube', { format: 'short', fields: { title: 'Planting day' }, media: [mp4({ durationSec: 75, ...over })] }), ctxFor(yt));

  it('YT-6 needs confirmation over 60 s without cleared audio', () => {
    expect(ids(short(), 'confirm')).toContain('YT-6');
  });
  it('YT-6 passes once audio is cleared', () => {
    expect(ids(short({ audioCleared: true }))).not.toContain('YT-6');
  });
  it('YT-6 asks the same when a Short goes out as a video, and not for a wide or a longer video', () => {
    const real = (over: Parameters<typeof mp4>[0]) => ids(validateVariant(variant('youtube', { media: [mp4({ durationSec: 90, width: 1080, height: 1920, ...over })] }), ctxFor(getProfile('youtube')!)), 'confirm');
    expect(real({})).toContain('YT-6');
    expect(real({ width: 1920, height: 1080 })).not.toContain('YT-6');
    expect(real({ durationSec: 200 })).not.toContain('YT-6');
  });
  it('YT-1 a description with < or > is stopped: YouTube refuses it', () => {
    const issues = validateVariant(variant('youtube', { caption: 'Trees <3', media: [mp4({ durationSec: 30 })], options: { captionOnly: true } }), ctxFor(getProfile('youtube')!)).issues;
    expect(issues.filter((i) => i.ruleId === 'YT-1').map((i) => i.message)).toEqual(['YouTube does not take < in the caption.']);
  });
  it('YT-F-short blocks a Short over the profile maximum', () => {
    expect(ids(short({ durationSec: 181, audioCleared: true }), 'block')).toContain('YT-F-short');
  });
});

describe('Pinterest (Doc B: 6-layer SEO check)', () => {
  const pin = testProfile('pinterest', {
    fields: {
      title: { counting: s('utf16' as const), maxLength: s(100), required: s(true) },
      link: { counting: s('utf16' as const), maxLength: s(2048), required: s(true) },
    },
    formats: { pin: { kind: 'images', maxItems: s(1), images: { mimeTypes: s(['image/jpeg', 'image/png']) } } },
  });
  const good = () =>
    variant('pinterest', {
      format: 'pin',
      fields: { title: 'Tree planting guide for small yards', link: 'https://treegens.org/guide', board_id: '123' },
      media: [jpeg({ width: 1000, height: 1500, fileName: 'tree-planting-guide.jpg' })],
      options: { primaryKeyword: 'tree planting' },
    });

  it('PIN-5 appends UTM parameters and records the change', () => {
    const r = validateVariant(good(), ctxFor(pin));
    expect(r.variant.fields.link).toContain('utm_source=pinterest');
    expect(r.variant.fields.link).toContain('utm_medium=organic');
    expect(r.changes.map((c) => c.ruleId)).toContain('PIN-5');
    expect(r.ok).toBe(true);
  });
  it('PIN-4 blocks a Pin with no board', () => {
    const v = good();
    delete v.fields.board_id;
    expect(ids(validateVariant(v, ctxFor(pin)), 'block')).toContain('PIN-4');
  });
  it('PIN-2 warns when the keyword is not in the first 3 words of the title', () => {
    const v = good();
    v.fields.title = 'Simple easy ways for tree planting';
    expect(ids(validateVariant(v, ctxFor(pin)), 'warn')).toContain('PIN-2');
  });
  it('PIN-8 warns on a camera file name', () => {
    const v = good();
    v.media = [jpeg({ width: 1000, height: 1500, fileName: 'IMG_1234.jpg' })];
    expect(ids(validateVariant(v, ctxFor(pin)), 'warn')).toContain('PIN-8');
  });
  it('PIN-F-ratio warns when the image is not 2:3', () => {
    const v = good();
    v.media = [jpeg({ width: 1080, height: 1080, fileName: 'tree-planting.jpg' })];
    expect(ids(validateVariant(v, ctxFor(pin)), 'warn')).toContain('PIN-F-ratio');
  });
  it('PIN-5 blocks a Pin with no link', () => {
    const v = good();
    v.fields.link = '';
    expect(ids(validateVariant(v, ctxFor(pin)), 'block')).toContain('PIN-5');
  });
});

// ---------- Rules for every platform ----------

describe('Cross-posting blockers', () => {
  const li = testProfile('linkedin');

  it('ALL-3 blocks "link in bio" outside Instagram', () => {
    const r = validateVariant(variant('linkedin', { caption: 'Full guide: link in bio' }), ctxFor(li));
    expect(ids(r, 'block')).toContain('ALL-3');
  });
  it('ALL-3 blocks a handle that does not resolve on this platform', () => {
    const r = validateVariant(
      variant('linkedin', { caption: 'Thanks @treegens_ig for the help' }),
      ctxFor(li, { knownHandles: new Set(['treegens']) }),
    );
    expect(ids(r, 'block')).toContain('ALL-3');
  });
  it('ALL-1 blocks a caption identical to another platform\'s variant', () => {
    const r = validateVariant(
      variant('linkedin', { caption: 'We planted 500 trees.' }),
      ctxFor(li, { siblings: [{ platform: 'facebook', caption: 'We  planted 500 trees. ' }] }),
    );
    expect(ids(r, 'block')).toContain('ALL-1');
    // the platform's own name, not our word for it
    expect(r.issues.find((x) => x.ruleId === 'ALL-1')?.message).toMatch(/Same caption as the Facebook Pages version/);
  });
  it('ALL-1 blocks the same hashtag block reused on another platform', () => {
    const r = validateVariant(
      variant('linkedin', { caption: 'Different words here. #trees #climate #reforest' }),
      ctxFor(li, { siblings: [{ platform: 'instagram', caption: 'Other text #reforest #trees #climate' }] }),
    );
    expect(ids(r, 'block')).toContain('ALL-1');
  });
  it('ALL-5 blocks a duplicate of a recent post on the same account', () => {
    const hash = contentHash(variant('linkedin', { caption: 'Same words.' }));
    const r = validateVariant(variant('linkedin', { caption: 'Same   words.' }), ctxFor(li, { recentHashes: new Set([hash]) }));
    expect(ids(r, 'block')).toContain('ALL-5');
  });
});

describe('Voice rules enforced in code (AR-8.6)', () => {
  const li = testProfile('linkedin');
  it('AR-8.6 blocks an em dash', () => {
    expect(ids(validateVariant(variant('linkedin', { caption: 'Trees — everywhere' }), ctxFor(li)), 'block')).toContain('AR-8.6');
  });
  it('AR-8.6 blocks "Record Holder" and names the replacement', () => {
    const r = validateVariant(variant('linkedin', { caption: 'A Guinness record holder again' }), ctxFor(li));
    const issue = r.issues.find((i) => i.ruleId === 'AR-8.6');
    expect(issue?.severity).toBe('block');
    expect(issue?.message).toContain('Record Breaker');
  });
  it('AR-8.6 checks every text field, not only the caption', () => {
    const r = validateVariant(variant('linkedin', { fields: { first_comment: 'More — here' } }), ctxFor(li));
    expect(ids(r, 'block')).toContain('AR-8.6');
  });
});

describe('Media and structure', () => {
  it('blocks mixing images and video where the profile forbids it', () => {
    const p = testProfile('x', { mixImagesAndVideo: s(false) });
    const r = validateVariant(variant('x', { format: 'image', media: [jpeg(), mp4()] }), ctxFor(p));
    expect(ids(r, 'block')).toContain('X-F-mix');
  });
  it('D-205 X takes a GIF only by itself, and says so once', () => {
    const issues = (...media: ReturnType<typeof jpeg>[]) =>
      validateVariant(variant('x', { format: 'image', media }), ctxFor(getProfile('x')!)).issues.filter((i) => /GIF/.test(i.message));
    const gif = () => jpeg({ mime: 'image/gif' });
    expect(issues(jpeg(), gif())).toEqual([expect.objectContaining({ severity: 'block', message: 'X (Twitter) takes a GIF only by itself. Post it without the other files, or leave it out.' })]);
    expect(issues(gif(), gif())).toHaveLength(1);
    expect(issues(gif())).toEqual([]);
    expect(issues(jpeg(), jpeg())).toEqual([]);
  });
  it('blocks more items than the format allows', () => {
    const p = testProfile('x');
    const r = validateVariant(variant('x', { format: 'image', media: [jpeg(), jpeg(), jpeg(), jpeg(), jpeg()] }), ctxFor(p));
    expect(ids(r, 'block')).toContain('X-F-image');
  });
  it('accepts a MIME wildcard from the profile and still rejects other types', () => {
    const p = testProfile('youtube', { formats: { short: { kind: 'video', video: { containers: s(['video/*']) } } } });
    expect(validateVariant(variant('youtube', { format: 'short', media: [mp4()] }), ctxFor(p)).ok).toBe(true);
    const r = validateVariant(variant('youtube', { format: 'short', media: [mp4({ mime: 'image/gif' })] }), ctxFor(p));
    expect(r.issues.map((i) => i.ruleId)).toContain('YT-F-short');
  });
  it('blocks a format the platform does not have', () => {
    const r = validateVariant(variant('x', { format: 'story' }), ctxFor(testProfile('x')));
    expect(ids(r, 'block')).toContain('X-F-story');
  });
  it('blocks a missing required field', () => {
    const p = testProfile('youtube', { fields: { title: { counting: s('utf16' as const), maxLength: s(100), required: s(true) } } });
    expect(ids(validateVariant(variant('youtube'), ctxFor(p)), 'block')).toContain('YT-1');
  });
});

describe('Rule grades', () => {
  it('HARD rules ignore owner overrides', () => {
    const p = testProfile('linkedin');
    const r = validateVariant(variant('linkedin', { caption: 'link in bio' }), ctxFor(p, { overrides: { 'ALL-3': false } }));
    expect(ids(r, 'block')).toContain('ALL-3');
  });
  it('ALL-6 warns when a value-first post carries a link, and can be switched off', () => {
    const p = testProfile('bluesky');
    const v = variant('bluesky', { caption: 'Guide https://treegens.org', intent: 'value_first' });
    expect(ids(validateVariant(v, ctxFor(p)), 'warn')).toContain('ALL-6');
    expect(ids(validateVariant(v, ctxFor(p, { overrides: { 'ALL-6': false } })))).not.toContain('ALL-6');
  });
});

// ---------- Phase 1 review fixes ----------

describe('Review fixes: no silent edits, no damaged links (AR-0.2)', () => {
  const th = testProfile('threads', { hashtags: { maxLength: s(50) } });
  const fb = testProfile('facebook', { fields: { first_comment: { counting: s('utf16' as const), maxLength: s(8000) } } });

  it('TH-3 leaves a link with a #fragment intact', () => {
    const r = validateVariant(variant('threads', { caption: 'Pricing https://treegens.org/#pricing #Trees' }), ctxFor(th));
    expect(r.variant.caption).toBe('Pricing https://treegens.org/#pricing');
  });

  it('TH-3 does not treat #1 as a hashtag', () => {
    const r = validateVariant(variant('threads', { caption: 'We are #1 at planting' }), ctxFor(th));
    expect(r.variant.caption).toBe('We are #1 at planting');
    expect(r.changes).toHaveLength(0);
  });

  it('FB-4 only removes the link and its space, nothing else in the caption', () => {
    const caption = 'Two  spaces stay , and so does this.\nRead https://treegens.org today';
    const r = validateVariant(variant('facebook', { caption }), ctxFor(fb));
    expect(r.variant.caption).toBe('Two  spaces stay , and so does this.\nRead today');
  });

  it('FB-4 keeps the link in the caption when it is the whole post', () => {
    const r = validateVariant(variant('facebook', { caption: 'https://treegens.org' }), ctxFor(fb));
    expect(r.variant.caption).toBe('https://treegens.org');
    expect(r.changes).toHaveLength(0);
  });

  it('TT-2 replaces only the line breaks', () => {
    const tt = testProfile('tiktok', { caption: { counting: s('utf16' as const), maxLength: s(2200), newlinesPreserved: s(false) } });
    const r = validateVariant(variant('tiktok', { format: 'video', caption: 'Ends with space \nnext', media: [mp4()] }), ctxFor(tt));
    expect(r.variant.caption).toBe('Ends with space next');
  });
});

describe('Review fixes: missing data never passes a HARD check', () => {
  it('blocks a video whose duration was not probed', () => {
    const p = testProfile('x');
    const r = validateVariant(variant('x', { format: 'video', media: [mp4({ durationSec: undefined })] }), ctxFor(p));
    expect(ids(r, 'block')).toContain('X-F-video');
  });

  it('blocks media with zero height instead of passing the ratio check', () => {
    const p = testProfile('x');
    expect(ids(validateVariant(variant('x', { format: 'image', media: [jpeg({ height: 0 })] }), ctxFor(p)), 'block')).toContain('X-F-image');
  });

  it('blocks a video with an unknown codec where the profile lists codecs', () => {
    const p = testProfile('x', { formats: { video: { kind: 'video', video: { containers: s(['video/mp4']), videoCodecs: s(['h264'] as const) } } } as never });
    expect(ids(validateVariant(variant('x', { format: 'video', media: [mp4({ videoCodec: undefined })] }), ctxFor(p)), 'block')).toContain('X-F-video');
  });

  it('asks for confirmation when a format needs an account type that is not known', () => {
    const p = testProfile('instagram', { formats: { story: { kind: 'images', accountTypes: s(['business']) } } as never });
    expect(ids(validateVariant(variant('instagram', { format: 'story' }), ctxFor(p)), 'confirm')).toContain('IG-F-story');
  });

  it('ALL-3 asks for confirmation of mentions when the handle map is not loaded', () => {
    const r = validateVariant(variant('linkedin', { caption: 'Thanks @someone' }), ctxFor(testProfile('linkedin')));
    expect(ids(r, 'confirm')).toContain('ALL-3');
  });

  it('ALL-1 still blocks when one extra hashtag is added to a copied set', () => {
    const r = validateVariant(
      variant('linkedin', { caption: 'Other words. #trees #climate #reforest #new' }),
      ctxFor(testProfile('linkedin'), { siblings: [{ platform: 'instagram', caption: 'Text #reforest #trees #climate' }] }),
    );
    expect(ids(r, 'block')).toContain('ALL-1');
  });
});
