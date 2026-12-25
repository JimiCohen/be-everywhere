import { describe, expect, it } from 'vitest';
import { profiles } from '../profiles';
import { validateVariant } from './validate';
import { ctxFor, jpeg, mp4, variant } from './test-helpers';

/** Doc A hard limits, checked against the shipped profiles (not fixtures). */
const run = (platform: string, over: Parameters<typeof variant>[1]) =>
  validateVariant(variant(platform, over), ctxFor(profiles[platform]));
const blocks = (r: ReturnType<typeof run>) => r.issues.filter((i) => i.severity === 'block').map((i) => i.ruleId);

describe('Doc A hard limits with the real profiles', () => {
  it('X-1 X takes 280 weighted characters, not 281', () => {
    expect(blocks(run('x', { caption: 'a'.repeat(280) }))).not.toContain('X-1');
    expect(blocks(run('x', { caption: 'a'.repeat(281) }))).toContain('X-1');
  });

  it('X-1 a URL counts 23 on X however long it is', () => {
    const caption = 'a'.repeat(256) + ' https://treegens.org/' + 'p'.repeat(200);
    expect(blocks(run('x', { caption, options: { linkFeeApproved: true } }))).not.toContain('X-1');
  });

  it('X-7 the real X price is shown for a link', () => {
    const r = run('x', { caption: 'https://treegens.org' });
    expect(r.issues.find((i) => i.ruleId === 'X-7')?.message).toMatch(/\$0\.20/);
  });

  it('BS-1 Bluesky blocks 301 graphemes', () => {
    expect(blocks(run('bluesky', { caption: 'a'.repeat(300) }))).not.toContain('BS-1');
    expect(blocks(run('bluesky', { caption: 'a'.repeat(301) }))).toContain('BS-1');
  });

  it('IG-4 Instagram blocks a sixth hashtag', () => {
    const r = run('instagram', { format: 'image', caption: 'Grove #a #b #c #d #e #f', media: [jpeg()] });
    expect(blocks(r)).toContain('IG-4');
  });

  it('IG-F-image Instagram rejects PNG and 3:4 through the API', () => {
    expect(blocks(run('instagram', { format: 'image', media: [jpeg({ mime: 'image/png' })] }))).toContain('IG-F-image');
    expect(blocks(run('instagram', { format: 'image', media: [jpeg({ width: 1080, height: 1440 })] }))).toContain('IG-F-image');
  });

  it('TH-1 Threads counts emoji as UTF-8 bytes against 500', () => {
    expect(blocks(run('threads', { caption: '🌳'.repeat(125) }))).not.toContain('TH-1');
    expect(blocks(run('threads', { caption: '🌳'.repeat(126) }))).toContain('TH-1');
  });

  it('TH-1 Threads counts accented and CJK text as characters, not bytes', () => {
    expect(blocks(run('threads', { caption: 'é'.repeat(500) }))).not.toContain('TH-1');
    expect(blocks(run('threads', { caption: '木'.repeat(400) }))).not.toContain('TH-1');
  });

  it.each([
    ['x', 'video'], ['bluesky', 'video'], ['linkedin', 'video'], ['facebook', 'video'], ['facebook', 'reel'],
    ['instagram', 'reel'], ['threads', 'video'], ['tiktok', 'video'], ['youtube', 'short'], ['pinterest', 'video_pin'],
  ])('%s %s accepts a standard 1080x1920 H.264/AAC MP4', (platform, format) => {
    const r = run(platform, { format: format as never, media: [mp4({ fps: 30, audioCleared: true })] });
    const prefix = ctxFor(profiles[platform]).rulePrefix;
    expect(r.issues.filter((i) => i.ruleId.startsWith(`${prefix}-F-`) && i.severity === 'block')).toEqual([]);
  });

  it('YT-F-short Shorts stop at 180 seconds', () => {
    const short = (d: number) => run('youtube', { format: 'short', fields: { title: 'Planting day' }, media: [mp4({ durationSec: d, audioCleared: true })] });
    expect(blocks(short(180))).not.toContain('YT-F-short');
    expect(blocks(short(181))).toContain('YT-F-short');
  });

  it('YT-1 YouTube title is required and stops at 100 characters', () => {
    expect(blocks(run('youtube', { format: 'short', media: [mp4({ audioCleared: true })] }))).toContain('YT-1');
    expect(blocks(run('youtube', { format: 'short', fields: { title: 'a'.repeat(101) }, media: [mp4({ audioCleared: true })] }))).toContain('YT-1');
  });

  it('X-F-mix X, Bluesky and LinkedIn refuse photos and video together', () => {
    for (const p of ['x', 'bluesky', 'linkedin'])
      expect(blocks(run(p, { format: 'image', media: [jpeg(), mp4()] })), p).toContain(`${ctxFor(profiles[p]).rulePrefix}-F-mix`);
  });

  it('BS-F-image Bluesky takes 4 images at 2,000,000 bytes each', () => {
    expect(blocks(run('bluesky', { format: 'image', media: Array(5).fill(jpeg()) }))).toContain('BS-F-image');
    expect(blocks(run('bluesky', { format: 'image', media: [jpeg({ bytes: 2_000_001 })] }))).toContain('BS-F-image');
  });

  it('PIN-F-carousel Pinterest carousels stop at 5 images', () => {
    const media = Array(6).fill(jpeg({ width: 1000, height: 1500, fileName: 'tree-planting.jpg' }));
    expect(blocks(run('pinterest', { format: 'carousel', media }))).toContain('PIN-F-carousel');
  });
});
