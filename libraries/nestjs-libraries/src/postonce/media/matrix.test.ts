import { createHash } from 'crypto';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { profiles } from '../profiles';
import type { FormatId } from '../profiles/profile.schema';
import { rulePrefix } from '../profiles/strategy';
import { validateVariant } from '../validators/validate';
import { ctxFor, variant } from '../validators/test-helpers';
import type { MediaInfo } from '../validators/types';
import { Probe, probeMedia } from './ffmpeg';
import { formatsFor } from './plan';
import { RenditionResult, renderRendition } from './render';
import { Fixture, makeFixtures, removeTempDirs } from './test-fixtures';

let fixtures: Fixture[];
let probes: Map<string, Probe>;
let outDir: string;
const hashes = new Map<string, string>();
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

afterAll(() => removeTempDirs(fixtures, outDir));

beforeAll(async () => {
  fixtures = await makeFixtures();
  outDir = mkdtempSync(join(tmpdir(), 'postonce-renditions-'));
  probes = new Map();
  for (const f of fixtures) {
    probes.set(f.name, await probeMedia(f.path));
    hashes.set(f.name, sha(f.path));
  }
}, 120_000);

/** Validates media the way a scheduled variant would be: the real profile, the real validator. */
function formatBlocks(platform: string, format: string, media: MediaInfo[]) {
  const fmt = profiles[platform].formats[format as FormatId]!;
  const n = Math.max(fmt.minItems?.value ?? 1, 1);
  const r = validateVariant(
    variant(platform, {
      format: format as never,
      media: Array.from({ length: n }, () => ({ ...media[0], altText: 'A described picture' })),
      options: { accountType: fmt.accountTypes?.value[0] },
    }),
    ctxFor(profiles[platform]),
  );
  const prefix = rulePrefix(platform);
  return r.issues.filter((i) => i.severity === 'block' && (i.ruleId === `${prefix}-F-${format}` || i.ruleId === `${prefix}-F-mix`));
}

const results: { fixture: string; platform: string; format: string; result: RenditionResult }[] = [];

describe('fixture matrix: every fixture x platform rendition matches its profile (PLAN Phase 3)', () => {
  it('AR-4.2 every rendition is probed and passes validateVariant for its platform and format', async () => {
    for (const f of fixtures) {
      for (const [platform, profile] of Object.entries(profiles)) {
        for (const format of formatsFor(f.kind, profile).applicable) {
          const result = await renderRendition({ sourcePath: f.path, probe: probes.get(f.name), platform, format, outDir });
          results.push({ fixture: f.name, platform, format, result });
          const where = `${f.name} -> ${platform} ${format}`;
          if (result.status === 'needs_attention') {
            // only an over-length video may stop here, and it must carry a proposal (AR-4.6)
            expect(result.proposal, where).toBeDefined();
            expect(result.path, where).toBeUndefined();
            continue;
          }
          expect(result.status, `${where}: ${JSON.stringify(result.issues)}`).toBe('ready');
          expect(formatBlocks(platform, format, [result.probe!.info]), where).toEqual([]);
        }
      }
    }
    expect(results.filter((r) => r.result.status === 'ready').length).toBeGreaterThan(150);
  }, 600_000);

  it('AR-4.5 every video rendition is H.264/AAC MP4 with the moov atom first', () => {
    for (const { fixture, platform, format, result } of results.filter((r) => r.result.status === 'ready' && r.result.probe!.info.kind === 'video')) {
      const p = result.probe!;
      expect({ mime: p.info.mime, v: p.info.videoCodec, a: p.info.audioCodec ?? 'none', faststart: p.faststart }, `${fixture} -> ${platform} ${format}`).toMatchObject({
        mime: 'video/mp4',
        v: 'h264',
        faststart: true,
      });
      if (profiles[platform].formats[format as FormatId]?.video?.audioCodecs) expect(p.info.audioCodec).toBe('aac');
    }
  });

  it('AR-4.3 every picture rendition is sRGB with no other colour profile, and orientation is baked in', () => {
    const pictures = results.filter((r) => r.result.probe?.info.kind === 'image');
    expect(pictures.filter((r) => r.result.probe!.info.mime === 'image/jpeg').length).toBeGreaterThan(20);
    for (const { result } of pictures) {
      expect(result.probe!.colorSpace).toBe('srgb');
      expect(result.probe!.iccProfile).toBe(false);
    }
    const rotated = results.find((r) => r.fixture === 'exif-rotated.jpg' && r.platform === 'x')!;
    expect(rotated.result.probe!.info.height).toBeGreaterThan(rotated.result.probe!.info.width);
  });

  it('AR-4.3 the PNG and WebP fixtures come out as JPEG for the Instagram feed and never PNG for TikTok photos', () => {
    for (const name of ['landscape-alpha.png', 'square.webp', 'tall.png']) {
      expect(results.find((r) => r.fixture === name && r.platform === 'instagram' && r.format === 'image')!.result.probe!.info.mime).toBe('image/jpeg');
      expect(results.find((r) => r.fixture === name && r.platform === 'tiktok')!.result.probe!.info.mime).not.toBe('image/png');
    }
  });

  it('AR-0.2 every automatic change is listed with a rule ID', () => {
    const changed = results.filter((r) => r.result.status === 'ready' && r.result.changes.length);
    expect(changed.length).toBeGreaterThan(50);
    for (const { result } of changed) for (const c of result.changes) expect(c.ruleId).toMatch(/^(AR-[\d.]+|[A-Z]+-F-[a-z_]+|ALL-\d+)$/);
    const ig = results.find((r) => r.fixture === 'portrait-3x4.jpg' && r.platform === 'instagram' && r.format === 'image')!;
    expect(ig.result.changes.map((c) => c.description).join(' ')).toMatch(/blurred/i);
  });

  it('AR-4.6 the 100 s clip gets a proposal, not a file, on Facebook Reels and Instagram Stories, and renders where it fits', () => {
    const long = results.filter((r) => r.fixture === 'long-100s.mp4');
    const stopped = long.filter((r) => r.result.status === 'needs_attention').map((r) => `${r.platform} ${r.format}`);
    expect(stopped).toEqual(expect.arrayContaining(['facebook reel', 'instagram story']));
    expect(stopped).not.toContain('instagram reel');
    expect(long.find((r) => r.platform === 'instagram' && r.format === 'reel')!.result.status).toBe('ready');
  });

  it('AR-4.1 the original uploads are byte for byte unchanged after every rendition was built', () => {
    for (const f of fixtures) expect(sha(f.path), f.name).toBe(hashes.get(f.name));
  });
});

describe('carousels and approved edits', () => {
  it('AR-4.4 Instagram carousel items are fitted to slide 1 ratio', async () => {
    const names = ['portrait-3x4.jpg', 'wide.jpg', 'square.webp', 'tall.png'];
    const first = await renderRendition({ sourcePath: fixtures.find((f) => f.name === names[0])!.path, platform: 'instagram', format: 'carousel', outDir });
    const ratio = first.probe!.info.width / first.probe!.info.height;
    for (const n of names.slice(1)) {
      const r = await renderRendition({ sourcePath: fixtures.find((f) => f.name === n)!.path, platform: 'instagram', format: 'carousel', outDir, aspect: ratio });
      expect(r.status).toBe('ready');
      expect(r.probe!.info.width / r.probe!.info.height, n).toBeCloseTo(ratio, 2);
    }
  }, 60_000);

  it('AR-4.6 an approved cut renders only the chosen window and says so', async () => {
    const r = await renderRendition({
      sourcePath: fixtures.find((f) => f.name === 'long-100s.mp4')!.path,
      platform: 'facebook',
      format: 'reel',
      outDir,
      edit: { startSec: 10, endSec: 40 },
    });
    expect(r.status).toBe('ready');
    expect(r.probe!.info.durationSec).toBeCloseTo(30, 0);
    expect(r.changes.find((c) => c.ruleId === 'AR-4.6')?.description).toMatch(/0:10.*0:40/);
  }, 60_000);

  it('AR-4.6 a cut window outside the video is refused', async () => {
    const r = await renderRendition({
      sourcePath: fixtures.find((f) => f.name === 'landscape.mp4')!.path,
      platform: 'facebook',
      format: 'reel',
      outDir,
      edit: { startSec: 2, endSec: 50 },
    });
    expect(r.status).toBe('needs_attention');
    expect(r.path).toBeUndefined();
  }, 60_000);
});
