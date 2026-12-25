import { writeFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeMedia } from './ffmpeg';
import { Fixture, makeFixtures, removeTempDirs } from './test-fixtures';

let fixtures: Fixture[];
const fx = (name: string) => fixtures.find((f) => f.name === name)!;

afterAll(() => removeTempDirs(fixtures));

beforeAll(async () => {
  fixtures = await makeFixtures();
}, 120_000);

describe('probe (AR-4.2, D-023)', () => {
  it('AR-4.2 every fixture probes to the MediaInfo the file really has', async () => {
    for (const f of fixtures) {
      const { info } = await probeMedia(f.path);
      expect(info.kind, f.name).toBe(f.kind);
      expect(info.mime, f.name).toBe(f.expect.mime);
      expect([info.width, info.height], f.name).toEqual([f.expect.width, f.expect.height]);
      expect(info.bytes, f.name).toBeGreaterThan(0);
      if (f.kind === 'video') {
        expect(info.durationSec, f.name).toBeCloseTo(f.expect.durationSec!, 0);
        expect(info.videoCodec, f.name).toBeTruthy();
        expect(info.fps, f.name).toBeGreaterThan(0);
      }
    }
  }, 60_000);

  it('AR-4.2 reports codecs as ffprobe codec_name values, as the profiles store them (D-020)', async () => {
    expect((await probeMedia(fx('landscape.mp4').path)).info).toMatchObject({ videoCodec: 'h264', audioCodec: 'aac', fps: 30 });
    expect((await probeMedia(fx('vertical-hevc.mov').path)).info).toMatchObject({ videoCodec: 'hevc', audioCodec: 'aac' });
  }, 60_000);

  it('D-023 a video with no sound has no audio codec, so a profile that checks audio blocks it as not probed', async () => {
    const p = await probeMedia(fx('low-fps-silent.mp4').path);
    expect(p.hasAudio).toBe(false);
    expect(p.info.audioCodec).toBeUndefined();
    expect(p.info).toMatchObject({ videoCodec: 'mpeg4', fps: 15 });
  }, 60_000);

  it('AR-4.2 width and height are as displayed: rotation metadata and EXIF orientation are applied', async () => {
    const v = await probeMedia(fx('rotated.mp4').path);
    expect(v.rotation).toBe(90);
    expect([v.info.width, v.info.height]).toEqual([360, 640]);
    const i = await probeMedia(fx('exif-rotated.jpg').path);
    expect([i.info.width, i.info.height]).toEqual([200, 300]);
  }, 60_000);

  it('AR-4.5 tells a faststart MP4 (moov first) from one with the moov at the end', async () => {
    expect((await probeMedia(fx('landscape.mp4').path)).faststart).toBe(true);
    expect((await probeMedia(fx('low-fps-silent.mp4').path)).faststart).toBe(false);
  }, 60_000);

  it('AR-4.3 reports the colour space, so a CMYK photo is known to need converting', async () => {
    expect((await probeMedia(fx('cmyk.jpg').path)).colorSpace).toBe('cmyk');
    expect((await probeMedia(fx('portrait-3x4.jpg').path)).colorSpace).toBe('srgb');
  }, 60_000);

  it('D-023 a file that is not media fails loudly instead of returning a made-up MediaInfo', async () => {
    const bad = join(fixtures[0].path, '..', 'not-media.mp4');
    writeFileSync(bad, 'hello');
    await expect(probeMedia(bad)).rejects.toThrow(/probe/i);
  }, 60_000);
  it('AR-4.2 only plain local files are read: playlists and concat lists that point elsewhere are refused', async () => {
    const dir = join(fixtures[0].path, '..');
    const hls = join(dir, 'playlist.m3u8');
    writeFileSync(hls, '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile:///etc/hosts\n#EXT-X-ENDLIST\n');
    await expect(probeMedia(hls)).rejects.toThrow(/probe/i);
    const concat = join(dir, 'list.ffconcat');
    // a relative entry, which ffmpeg's concat reader would open if the format were allowed
    writeFileSync(concat, 'ffconcat version 1.0\nfile landscape.mp4\n');
    await expect(probeMedia(concat)).rejects.toThrow(/probe/i);
    await expect(probeMedia('relative/clip.mp4')).rejects.toThrow(/absolute local file/);
  }, 60_000);
});
