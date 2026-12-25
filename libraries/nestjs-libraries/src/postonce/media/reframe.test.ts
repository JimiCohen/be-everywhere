import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeMedia } from './ffmpeg';
import { cropProblem } from './reframe';
import { renderRendition } from './render';
import { Fixture, makeFixtures, removeTempDirs } from './test-fixtures';

let fixtures: Fixture[];
let out: string;
const fx = (name: string) => fixtures.find((f) => f.name === name)!.path;

afterAll(() => removeTempDirs(fixtures, out));

beforeAll(async () => {
  fixtures = await makeFixtures();
  out = mkdtempSync(join(tmpdir(), 'postonce-reframe-'));
}, 120_000);

describe('reframing (ALL-14)', () => {
  it('ALL-14 a padded picture comes with a crop offer at the allowed ratio, and nothing is cropped', async () => {
    const r = await renderRendition({ sourcePath: fx('tall.png'), platform: 'instagram', format: 'image', outDir: out });
    expect(r.status).toBe('ready');
    expect(r.changes.some((c) => /Padded/.test(c.description))).toBe(true);
    expect(r.reframe).toMatchObject({ ruleId: 'ALL-14', ratio: 0.8 });
    const c = r.reframe!.crop;
    expect(c.width / c.height).toBeCloseTo(0.8, 2);
    expect(cropProblem(c, { width: 600, height: 2000 })).toBeUndefined();
    expect(r.reframe!.message).toMatch(/no face detection.*nothing is cropped until you do/);
  }, 30_000);

  it('ALL-14 an approved crop is applied instead of padding and listed as a change', async () => {
    const first = await renderRendition({ sourcePath: fx('tall.png'), platform: 'instagram', format: 'image', outDir: out });
    const r = await renderRendition({ sourcePath: fx('tall.png'), platform: 'instagram', format: 'image', outDir: out, crop: first.reframe!.crop });
    expect(r.status).toBe('ready');
    expect(r.changes.some((c) => /Padded/.test(c.description))).toBe(false);
    expect(r.changes).toContainEqual(expect.objectContaining({ ruleId: 'ALL-14', description: expect.stringMatching(/as you approved/) }));
    expect(r.reframe).toBeUndefined();
    expect(r.probe!.info.width / r.probe!.info.height).toBeCloseTo(0.8, 2);
  }, 30_000);

  it('ALL-14 a landscape clip for Reels is offered a 9:16 crop (playbook ratio); approving it makes a 9:16 video', async () => {
    const r = await renderRendition({ sourcePath: fx('landscape.mp4'), platform: 'instagram', format: 'reel', outDir: out });
    expect(r.status).toBe('ready');
    expect(r.reframe?.ratio).toBeCloseTo(0.5625, 4);
    const cropped = await renderRendition({ sourcePath: fx('landscape.mp4'), platform: 'instagram', format: 'reel', outDir: out, crop: r.reframe!.crop });
    expect(cropped.status).toBe('ready');
    const p = await probeMedia(cropped.path!);
    expect(p.info.width / p.info.height).toBeCloseTo(0.5625, 2);
    expect(cropped.changes.map((c) => c.ruleId)).toContain('ALL-14');
  }, 60_000);

  it('ALL-14 no offer when the picture already fits and the playbook names no ratio', async () => {
    const r = await renderRendition({ sourcePath: fx('square.webp'), platform: 'x', format: 'image', outDir: out });
    expect(r.reframe).toBeUndefined();
  }, 30_000);

  it('ALL-14 a crop outside the picture is refused', async () => {
    const r = await renderRendition({ sourcePath: fx('square.webp'), platform: 'x', format: 'image', outDir: out, crop: { x: 1000, y: 0, width: 400, height: 400 } });
    expect(r.status).toBe('needs_attention');
    expect(r.issues[0].message).toMatch(/outside/);
  }, 60_000);
});
