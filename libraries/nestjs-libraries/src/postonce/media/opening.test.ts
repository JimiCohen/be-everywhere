import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strategyFor } from '../profiles/strategy';
import { probeMedia } from './ffmpeg';
import { checkOpening, extractCover } from './opening';
import { Fixture, makeFixtures, removeTempDirs } from './test-fixtures';

let fixtures: Fixture[];
let dir: string;
const fx = (name: string) => fixtures.find((f) => f.name === name)!;

afterAll(() => removeTempDirs(fixtures, dir));

beforeAll(async () => {
  fixtures = await makeFixtures();
  dir = mkdtempSync(join(tmpdir(), 'postonce-opening-'));
}, 120_000);

describe('opening checks (ALL-11)', () => {
  it('ALL-11 thresholds come from the playbook data in strategy.json', () => {
    expect(strategyFor('tiktok')['ALL-11']).toMatchObject({ grade: 'DEFAULT', openingMaxSec: 0.5, openingWindowSec: 3 });
  });

  it('ALL-11 a vertical video opening on 1 s of black and silence is flagged for both, as warnings', async () => {
    const f = fx('black-opening.mp4');
    const r = await checkOpening(f.path, await probeMedia(f.path), strategyFor('tiktok'));
    const msgs = r.issues.map((i) => i.message).join(' ');
    expect(r.issues.every((i) => i.ruleId === 'ALL-11' && i.severity === 'warn')).toBe(true);
    expect(msgs).toMatch(/black/i);
    expect(msgs).toMatch(/silen/i);
    expect(r.contentStartSec).toBeGreaterThan(0.9);
    expect(r.contentStartSec).toBeLessThan(1.2);
  }, 30_000);

  it('ALL-11 a vertical video that opens on moving picture and sound is not flagged', async () => {
    const f = fx('vertical-hevc.mov');
    const r = await checkOpening(f.path, await probeMedia(f.path), strategyFor('tiktok'));
    expect(r.issues).toEqual([]);
    expect(r.contentStartSec).toBe(0);
  }, 30_000);

  it('ALL-11 a vertical video with no sound at all is flagged as a silent opening', async () => {
    const f = fx('vertical-silent.mp4');
    const r = await checkOpening(f.path, await probeMedia(f.path), strategyFor('tiktok'));
    expect(r.issues.map((i) => i.message).join(' ')).toMatch(/no sound/i);
  }, 30_000);

  it('ALL-11 landscape video is not short vertical video, so it is not checked', async () => {
    const f = fx('low-fps-silent.mp4');
    const p = await probeMedia(f.path);
    expect(p.info.width > p.info.height).toBe(true);
    expect((await checkOpening(f.path, p, strategyFor('tiktok'))).issues).toEqual([]);
  }, 30_000);

  it('ALL-11 is skipped when the owner turns the rule off', async () => {
    const f = fx('black-opening.mp4');
    const r = await checkOpening(f.path, await probeMedia(f.path), strategyFor('tiktok'), { 'ALL-11': false });
    expect(r.issues).toEqual([]);
  }, 60_000);
});

describe('cover frames', () => {
  it('a default cover is taken after the black opening, so it is never a black frame', async () => {
    const f = fx('black-opening.mp4');
    const out = join(dir, 'cover.jpg');
    const cover = await extractCover(f.path, out);
    expect(cover.atSec).toBeGreaterThan(0.9);
    const stats = await sharp(out).stats();
    expect(Math.max(...stats.channels.map((c) => c.mean))).toBeGreaterThan(40);
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 360, 640]);
  }, 30_000);

  it('the owner can pick the cover time; a time past the end is refused', async () => {
    const f = fx('landscape.mp4');
    expect((await extractCover(f.path, join(dir, 'c2.jpg'), 2.5)).atSec).toBe(2.5);
    await expect(extractCover(f.path, join(dir, 'c3.jpg'), 99)).rejects.toThrow(/past the end/);
  }, 30_000);
});
