import { execFile } from 'child_process';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import sharp, { OutputInfo } from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { profiles } from '../profiles';
import { safeBox } from './captions';
import { renderRendition } from './render';

const run = promisify(execFile);
import { removeTempDirs } from './test-fixtures';
let dir: string;
let blue: string;

afterAll(() => removeTempDirs(undefined, dir));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'postonce-captions-'));
  blue = join(dir, 'blue.mp4');
  // a flat blue vertical clip, so any caption pixel is easy to find
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=0x2040c0:size=1080x1920:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(dir, 'blue.mp4')]);
}, 60_000);

/** Raw RGB of one frame at `sec`. */
async function frame(path: string, sec: number) {
  const png = join(dir, `frame-${Math.random().toString(36).slice(2)}.png`);
  await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(sec), '-i', path, '-frames:v', '1', png]);
  return sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}

/** Brightest red channel value inside a rectangle (the blue background has red 0x20). */
function maxRed(img: { data: Buffer; info: OutputInfo }, x0: number, y0: number, x1: number, y1: number) {
  let max = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) max = Math.max(max, img.data[(y * img.info.width + x) * 3]);
  return max;
}

describe('burned-in captions (ALL-12)', () => {
  it('ALL-12 the caption box lies inside the profile safe zone', () => {
    const zone = profiles.instagram.formats.reel!.safeZone!.value;
    const box = safeBox(1080, 1920, zone);
    expect(box.x).toBeGreaterThanOrEqual(Math.ceil(1080 * zone.left));
    expect(box.y).toBeGreaterThanOrEqual(Math.ceil(1920 * zone.top));
    expect(box.x + box.width).toBeLessThanOrEqual(Math.floor(1080 * (1 - zone.right)));
    expect(box.y + box.height).toBeLessThanOrEqual(Math.floor(1920 * (1 - zone.bottom)));
  });

  it('ALL-12 captions are burned in during their cue and only inside the safe zone', async () => {
    const r = await renderRendition({
      sourcePath: blue,
      platform: 'instagram',
      format: 'reel',
      outDir: dir,
      captions: [{ startSec: 1, endSec: 3, text: 'Plant one tree today & watch it <grow>' }],
    });
    expect(r.status, JSON.stringify(r.issues)).toBe('ready');
    expect(r.changes.some((c) => c.ruleId === 'ALL-12')).toBe(true);
    const zone = profiles.instagram.formats.reel!.safeZone!.value;
    const { width: w, height: h } = r.probe!.info;
    const during = await frame(r.path!, 2);
    const before = await frame(r.path!, 0.2);
    const safe = { x0: Math.ceil(w * zone.left), y0: Math.ceil(h * zone.top), x1: Math.floor(w * (1 - zone.right)), y1: Math.floor(h * (1 - zone.bottom)) };
    // text is there during the cue
    expect(maxRed(during, safe.x0, safe.y0, safe.x1, safe.y1)).toBeGreaterThan(200);
    // nothing outside the safe zone changes: the bottom band and the side bands stay background blue
    expect(maxRed(during, 0, safe.y1 + 2, w, h)).toBeLessThan(80);
    expect(maxRed(during, 0, 0, w, safe.y0 - 2)).toBeLessThan(80);
    expect(maxRed(during, 0, 0, safe.x0 - 2, h)).toBeLessThan(80);
    expect(maxRed(during, safe.x1 + 2, 0, w, h)).toBeLessThan(80);
    // and not outside the cue time
    expect(maxRed(before, 0, 0, w, h)).toBeLessThan(80);
  }, 60_000);

  it('ALL-12 a format with no recorded safe zone is not offered burned captions; the reason is given', async () => {
    expect(profiles.threads.formats.video!.safeZone).toBeUndefined();
    const r = await renderRendition({ sourcePath: blue, platform: 'threads', format: 'video', outDir: dir, captions: [{ startSec: 0, endSec: 1, text: 'Hello' }] });
    expect(r.status).toBe('needs_attention');
    expect(r.issues[0]).toMatchObject({ ruleId: 'ALL-12', severity: 'block' });
    expect(r.path).toBeUndefined();
  }, 60_000);

  it('ALL-12 caption text that cannot fit the safe zone is refused whole, never cut', async () => {
    const r = await renderRendition({
      sourcePath: blue,
      platform: 'instagram',
      format: 'reel',
      outDir: dir,
      captions: [{ startSec: 0, endSec: 2, text: 'word '.repeat(400) }],
    });
    expect(r.status).toBe('needs_attention');
    expect(r.issues[0].message).toMatch(/does not fit/);
  }, 60_000);

  it('ALL-12 a cue outside the video time is refused', async () => {
    const r = await renderRendition({ sourcePath: blue, platform: 'instagram', format: 'reel', outDir: dir, captions: [{ startSec: 3, endSec: 9, text: 'Late' }] });
    expect(r.status).toBe('needs_attention');
  }, 60_000);
  it('ALL-12 YouTube Shorts and LinkedIn video now have sourced safe zones, so captions are offered there (D-045)', async () => {
    for (const [p, f] of [['youtube', 'short'], ['linkedin', 'video'], ['linkedin-page', 'video']] as const) {
      const zone = (profiles as any)[p].formats[f].safeZone;
      expect(zone, `${p} ${f}`).toMatchObject({ status: 'secondary' });
      expect(zone.source).toMatch(/^https:\/\//);
    }
    const r = await renderRendition({ sourcePath: blue, platform: 'youtube', format: 'short', outDir: dir, captions: [{ startSec: 0, endSec: 1, text: 'Hello' }] });
    expect(r.status).toBe('ready');
    expect(r.changes.map((c) => c.ruleId)).toContain('ALL-12');
  }, 60_000);
});
