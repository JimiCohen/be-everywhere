import { describe, expect, it } from 'vitest';
import { profiles } from '../profiles';
import { mp4, s, testProfile } from '../validators/test-helpers';
import { formatsFor, outputImageMime, proposeDuration, rulesFor, targetSize } from './plan';

const fmt = (platform: string, format: string) => profiles[platform].formats[format as never]!;

describe('decision table (media-pipeline rules)', () => {
  it('AR-4.9 a format that cannot take the input is skipped with a plain reason, never dropped', () => {
    const tiktok = formatsFor('image', profiles.tiktok);
    expect(tiktok.applicable).toEqual(['photo_post']);
    expect(tiktok.skipped.map((s) => s.format)).toContain('video');

    const linkedin = formatsFor('image', profiles.linkedin);
    expect(linkedin.applicable).toEqual(expect.arrayContaining(['image', 'carousel']));
    expect(linkedin.skipped.find((s) => s.format === 'document')?.reason).toMatch(/PDF|document/i);

    expect(formatsFor('video', profiles.pinterest).applicable).toEqual(['video_pin']);
    expect(formatsFor('image', profiles.instagram).applicable).toEqual(expect.arrayContaining(['image', 'carousel', 'story']));
  });

  it('AR-4.3 PNG and WebP become JPEG for the Instagram feed; TikTok photos take JPEG or WebP, never PNG', () => {
    const ig = rulesFor(fmt('instagram', 'image'), 'image')!;
    expect(outputImageMime('image/png', ig)).toBe('image/jpeg');
    expect(outputImageMime('image/webp', ig)).toBe('image/jpeg');
    const tt = rulesFor(fmt('tiktok', 'photo_post'), 'image')!;
    expect(outputImageMime('image/png', tt)).toBe('image/jpeg');
    expect(outputImageMime('image/webp', tt)).toBe('image/webp');
    // "image/*" keeps a format the platform takes
    expect(outputImageMime('image/png', rulesFor(fmt('bluesky', 'image'), 'image')!)).toBe('image/png');
  });

  it('IG-F-image a 3:4 photo is padded to 4:5 at the recommended 1080x1350, never cropped and never left at 3:4', () => {
    const t = targetSize({ width: 1080, height: 1440 }, rulesFor(fmt('instagram', 'image'), 'image')!, { even: false });
    expect(t).toMatchObject({ width: 1080, height: 1350, pad: true });
  });

  it('FB-F-reel a landscape video becomes exactly 9:16 with even sides at least the minimum width', () => {
    const t = targetSize({ width: 1280, height: 720 }, rulesFor(fmt('facebook', 'reel'), 'video')!, { even: true });
    expect(t.width / t.height).toBeCloseTo(0.5625, 4);
    expect(t.width % 2 + t.height % 2).toBe(0);
    expect(t.width).toBeGreaterThanOrEqual(540);
    expect(t.pad).toBe(true);
  });

  it('D-006 sizes follow the profile values, not numbers in code', () => {
    const p = testProfile('demo', {
      formats: { image: { kind: 'images', images: { mimeTypes: s(['image/jpeg']), aspectMin: s(1), aspectMax: s(1), maxWidth: s(500) } } },
    } as never);
    const t = targetSize({ width: 2000, height: 1000 }, rulesFor(p.formats.image!, 'image')!, { even: false });
    expect(t).toMatchObject({ width: 500, height: 500, pad: true });
  });

  it('a picture already inside every limit keeps its size and is not padded', () => {
    const t = targetSize({ width: 1080, height: 1350 }, rulesFor(fmt('instagram', 'image'), 'image')!, { even: false });
    expect(t).toEqual({ width: 1080, height: 1350, pad: false });
  });

  it('X-F-video the recommended 1280x720 box holds a portrait video upright, not shrunk to fit 720 high', () => {
    expect(targetSize({ width: 540, height: 960 }, rulesFor(fmt('x', 'video'), 'video')!, { even: true })).toEqual({ width: 540, height: 960, pad: false });
    expect(targetSize({ width: 1080, height: 1920 }, rulesFor(fmt('x', 'video'), 'video')!, { even: true })).toMatchObject({ width: 720, height: 1280 });
  });

  it('IG-F-image a landscape photo fits the recommended box turned on its side, in whole pixels', () => {
    expect(targetSize({ width: 1600, height: 900 }, rulesFor(fmt('instagram', 'image'), 'image')!, { even: false })).toMatchObject({ width: 1350, height: 759 });
  });

  it('a picture narrower than the minimum is scaled up to it', () => {
    const t = targetSize({ width: 200, height: 300 }, rulesFor(fmt('instagram', 'image'), 'image')!, { even: false });
    expect(t.width).toBeGreaterThanOrEqual(320);
  });
});

describe('duration proposals (AR-4.6)', () => {
  it('AR-4.6 a video over the limit yields a cut and a split for the owner to choose, never a trimmed file', () => {
    const p = proposeDuration(mp4({ durationSec: 100 }), profiles.facebook, 'reel')!;
    expect(p.ruleId).toBe('FB-F-reel');
    expect(p.maxSec).toBe(90);
    expect(p.options).toEqual([
      { kind: 'cut', parts: [{ startSec: 0, endSec: 90 }] },
      { kind: 'split', parts: [{ startSec: 0, endSec: 50 }, { startSec: 50, endSec: 100 }] },
    ]);
    expect(p.message).toMatch(/nothing is trimmed/i);
  });

  it('AR-4.6 a video inside the limits needs no proposal', () => {
    expect(proposeDuration(mp4({ durationSec: 100 }), profiles.instagram, 'reel')).toBeNull();
  });

  it('AR-4.6 split parts are never shorter than the platform minimum; if they would be, only the cut is offered', () => {
    const p = testProfile('demo', {
      formats: { video: { kind: 'video', video: { containers: s(['video/mp4']), minDurationSec: s(30), maxDurationSec: s(40) } } },
    } as never);
    const prop = proposeDuration(mp4({ durationSec: 50 }), p, 'video')!;
    expect(prop.options.map((o) => o.kind)).toEqual(['cut']);
  });

  it('AR-4.6 a video shorter than the minimum is reported, not padded with invented footage', () => {
    const prop = proposeDuration(mp4({ durationSec: 2 }), profiles.instagram, 'reel')!;
    expect(prop.options).toEqual([]);
    expect(prop.message).toMatch(/at least 3/);
  });
});
