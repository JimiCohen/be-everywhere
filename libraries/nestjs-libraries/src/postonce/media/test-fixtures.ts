import { execFile } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { promisify } from 'util';
import sharp from 'sharp';

/**
 * The fixture matrix: small media files generated with FFmpeg and sharp at test time, so nothing
 * binary is committed. Each one exercises a branch of the media engine. Generation calls the real
 * binaries directly (not the engine), so the tests probe real files and cannot pass on a mock.
 */
const run = promisify(execFile);
const ffmpeg = (args: string[]) => run(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-y', ...args]);

export interface Fixture {
  name: string;
  kind: 'image' | 'video';
  path: string;
  /** what the probe must report, display orientation applied */
  expect: { width: number; height: number; mime: string; durationSec?: number };
}

const tone = (sec: number) => ['-f', 'lavfi', '-t', String(sec), '-i', 'sine=frequency=440:sample_rate=48000'];
const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'];
const aac = ['-c:a', 'aac', '-b:a', '128k'];

export async function makeFixtures(dir = mkdtempSync(join(tmpdir(), 'postonce-media-'))): Promise<Fixture[]> {
  try {
    return await buildFixtures(dir);
  } catch (e) {
    // a setup that fails half way must not leave its folder behind either
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

async function buildFixtures(dir: string): Promise<Fixture[]> {
  const p = (f: string) => join(dir, f);
  const out: Fixture[] = [];
  const image = async (name: string, mime: string, width: number, height: number, make: (path: string) => Promise<unknown>) => {
    await make(p(name));
    out.push({ name, kind: 'image', path: p(name), expect: { width, height, mime } });
  };
  const gradient = (w: number, h: number, alpha = false) =>
    sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g"><stop offset="0" stop-color="#1b6" stop-opacity="${alpha ? 0.2 : 1}"/><stop offset="1" stop-color="#c63"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 4}" fill="#fff"/></svg>`,
      ),
    );

  // PNG with transparency: Instagram takes JPEG only (AR-4.3)
  await image('landscape-alpha.png', 'image/png', 1600, 900, (f) => gradient(1600, 900, true).png().toFile(f));
  // 3:4 JPEG: never sent to Instagram as 3:4 through the API
  await image('portrait-3x4.jpg', 'image/jpeg', 1080, 1440, (f) => gradient(1080, 1440).jpeg().toFile(f));
  // WebP: converted where the platform does not take it (AR-4.3)
  await image('square.webp', 'image/webp', 1200, 1200, (f) => gradient(1200, 1200).webp().toFile(f));
  // very tall PNG: padded, never cropped, to fit a ratio range
  await image('tall.png', 'image/png', 600, 2000, (f) => gradient(600, 2000).png().toFile(f));
  // very wide JPEG: wider than 1.91:1
  await image('wide.jpg', 'image/jpeg', 2400, 800, (f) => gradient(2400, 800).jpeg().toFile(f));
  // CMYK JPEG: must come out sRGB
  await image('cmyk.jpg', 'image/jpeg', 800, 1000, (f) => gradient(800, 1000).toColourspace('cmyk').jpeg().toFile(f));
  // phone photo stored sideways with an EXIF orientation: displayed 200x300
  await image('exif-rotated.jpg', 'image/jpeg', 200, 300, (f) => gradient(300, 200).jpeg().withMetadata({ orientation: 6 }).toFile(f));
  // large noisy photo, about 11 MB: over every platform's size cap, so it must be compressed or scaled
  await image('noise-large.jpg', 'image/jpeg', 4000, 3000, (f) =>
    sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 0, g: 0, b: 0 }, noise: { type: 'gaussian', mean: 128, sigma: 60 } } })
      .jpeg({ quality: 95 })
      .toFile(f),
  );

  const video = async (name: string, mime: string, width: number, height: number, durationSec: number, args: string[]) => {
    await ffmpeg([...args, p(name)]);
    out.push({ name, kind: 'video', path: p(name), expect: { width, height, mime, durationSec } });
  };

  // ordinary landscape H.264/AAC MP4
  await video('landscape.mp4', 'video/mp4', 1280, 720, 4, [
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', ...tone(4), '-t', '4', ...h264, ...aac, '-movflags', '+faststart',
  ]);
  // vertical HEVC in a QuickTime file: X takes H.264 only
  await video('vertical-hevc.mov', 'video/quicktime', 540, 960, 4, [
    '-f', 'lavfi', '-i', 'testsrc2=size=540x960:rate=30', ...tone(4), '-t', '4', '-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', ...aac, '-f', 'mov',
  ]);
  // MPEG-4 Part 2 at 15 fps, no sound, moov at the end: codec, frame rate and faststart all need fixing
  await video('low-fps-silent.mp4', 'video/mp4', 320, 240, 4, [
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15', '-t', '4', '-c:v', 'mpeg4',
  ]);
  // vertical with no audio stream at all (ALL-11 silent opening)
  await video('vertical-silent.mp4', 'video/mp4', 360, 640, 3, [
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-t', '3', ...h264, '-movflags', '+faststart',
  ]);
  // 1 s of black and silence before the content (ALL-11)
  await video('black-opening.mp4', 'video/mp4', 360, 640, 4, [
    '-f', 'lavfi', '-i', 'color=black:size=360x640:rate=30:duration=1',
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=3',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1',
    ...tone(3),
    '-filter_complex', '[0:v][2:a][1:v][3:a]concat=n=2:v=1:a=1[v][a]', '-map', '[v]', '-map', '[a]', ...h264, ...aac, '-movflags', '+faststart',
  ]);
  // phone video stored landscape with a 90 degree display rotation: displayed 360x640
  const raw = p('rotated-src.mp4');
  await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', ...tone(3), '-t', '3', ...h264, ...aac, raw]);
  await video('rotated.mp4', 'video/mp4', 360, 640, 3, ['-display_rotation', '90', '-i', raw, '-c', 'copy']);
  // 100 s vertical clip: longer than Facebook Reels (90 s) and Instagram Stories (60 s), so those get a proposal (AR-4.6)
  await video('long-100s.mp4', 'video/mp4', 180, 320, 100, [
    '-f', 'lavfi', '-i', 'testsrc2=size=180x320:rate=2', ...tone(100), '-t', '100', ...h264, ...aac, '-movflags', '+faststart',
  ]);
  return out;
}

/** Removes the fixture folder and any other temp folders a test file made, so runs leave nothing in tmpdir. */
export function removeTempDirs(fixtures: Fixture[] | undefined, ...dirs: (string | undefined)[]) {
  for (const d of [fixtures?.[0] && dirname(fixtures[0].path), ...dirs]) if (d) rmSync(d, { recursive: true, force: true });
}
