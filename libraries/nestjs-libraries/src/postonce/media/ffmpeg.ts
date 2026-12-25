import { execFile, spawn } from 'child_process';
import { closeSync, openSync, readSync, statSync } from 'fs';
import { isAbsolute } from 'path';
import sharp from 'sharp';
import type { MediaInfo } from '../validators/types';

/**
 * Thin wrappers over the ffmpeg and ffprobe binaries (FFMPEG_PATH / FFPROBE_PATH, else PATH).
 * Arguments go as an array, never through a shell. A missing binary is an error, never a skipped step.
 */

/** Longest a single ffmpeg run may take before it is killed and the rendition fails. */
const RUN_TIMEOUT_MS = 30 * 60 * 1000;

function run(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, timeout: RUN_TIMEOUT_MS }, (err, stdout, stderr) => {
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? `${bin} is not installed or not on PATH.` : `${bin} failed: ${String(stderr).trim().split('\n').slice(-3).join(' ')}`));
      } else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/**
 * Inputs may only be local files in a media container or the built-in generators (lavfi). This stops
 * an uploaded playlist (HLS, concat) from making FFmpeg read other files or fetch URLs.
 */
const INPUT_GUARD = [
  '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,flv,image2,png_pipe,jpeg_pipe,webp_pipe,gif,gif_pipe,bmp_pipe,tiff_pipe,lavfi',
];
const guardInputs = (args: string[]) => args.flatMap((a, i) => (a === '-i' && i < args.length - 1 ? [...INPUT_GUARD, a] : [a]));

/** Only absolute paths reach the binaries, so a name can never be read as an option or a URL. */
export function assertLocalPath(path: string) {
  if (!isAbsolute(path)) throw new Error(`Media path must be an absolute local file path, got "${path}".`);
}

/**
 * Runs ffmpeg. With `onTime`, ffmpeg writes its progress to stdout (`-progress pipe:1`) and each
 * `out_time_us` value is passed on in seconds of output written, so a long transcode reports as it goes.
 */
export function ffmpeg(args: string[], onTime?: (sec: number) => void): Promise<{ stdout: string; stderr: string }> {
  const bin = process.env.FFMPEG_PATH || 'ffmpeg';
  const full = ['-hide_banner', '-nostdin', '-y', ...guardInputs(args)];
  if (!onTime) return run(bin, full);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-progress', 'pipe:1', '-stats_period', '0.1', '-nostats', ...full], { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
    let stderr = '';
    let pending = '';
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-64 * 1024)));
    child.stdout.on('data', (d) => {
      const lines = (pending + d).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m) onTime(Number(m[1]) / 1e6);
      }
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? `${bin} is not installed or not on PATH.` : `${bin} failed: ${err.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: '', stderr });
      else reject(new Error(`${bin} failed${signal ? ` (${signal})` : ''}: ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}
const ffprobe = (args: string[]) => run(process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', ...guardInputs(args)]);

/** MediaInfo plus what the engine needs beyond it to check a rendition. */
export interface Probe {
  info: MediaInfo;
  hasAudio: boolean;
  /** display rotation in degrees from the video's display matrix; already applied to width and height */
  rotation: number;
  /** MP4/MOV only: true when the moov atom comes before the media data (AR-4.5) */
  faststart?: boolean;
  /** images only: libvips colour space, e.g. srgb or cmyk */
  colorSpace?: string;
  /** images only: an embedded ICC profile is present */
  iccProfile: boolean;
  audioKbps?: number;
  /** video only: pixel format, e.g. yuv420p */
  pixFmt?: string;
}

const IMAGE_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  tiff: 'image/tiff',
  avif: 'image/avif',
  heif: 'image/heif',
  bmp: 'image/bmp',
};

interface FfStream {
  codec_type: string;
  codec_name: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  bit_rate?: string;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number }[];
}
interface FfFormat {
  format_name: string;
  duration?: string;
  tags?: Record<string, string>;
}

/** Probes a file into MediaInfo. Throws when the file is not readable media: never guesses (D-023). */
export async function probeMedia(path: string): Promise<Probe> {
  assertLocalPath(path);
  const bytes = statSync(path).size;
  let json: { streams?: FfStream[]; format?: FfFormat };
  try {
    json = JSON.parse((await ffprobe(['-print_format', 'json', '-show_format', '-show_streams', '-i', path])).stdout);
  } catch (e) {
    throw new Error(`Could not probe ${path}: ${(e as Error).message}`);
  }
  const streams = json.streams ?? [];
  const format = json.format;
  const v = streams.find((s) => s.codec_type === 'video');
  if (!format || !v) throw new Error(`Could not probe ${path}: no picture found.`);

  if (/_pipe$|^image2$|^gif$|^webp/.test(format.format_name)) return probeImage(path, bytes);

  const a = streams.find((s) => s.codec_type === 'audio');
  const rotation = normalizeRotation(Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0));
  const sideways = rotation === 90 || rotation === 270;
  const duration = Number(format.duration);
  if (!v.width || !v.height || !Number.isFinite(duration)) throw new Error(`Could not probe ${path}: dimensions or duration missing.`);
  const isMp4Family = format.format_name.includes('mp4');
  return {
    info: {
      kind: 'video',
      mime: videoMime(format, v, a),
      bytes,
      width: sideways ? v.height : v.width,
      height: sideways ? v.width : v.height,
      durationSec: Math.round(duration * 1000) / 1000,
      fps: frameRate(v.avg_frame_rate) ?? frameRate(v.r_frame_rate),
      videoCodec: v.codec_name,
      audioCodec: a?.codec_name,
    },
    hasAudio: !!a,
    rotation,
    faststart: isMp4Family ? moovBeforeMdat(path) : undefined,
    iccProfile: false,
    audioKbps: a?.bit_rate ? Math.round(Number(a.bit_rate) / 1000) : undefined,
    pixFmt: v.pix_fmt,
  };
}

async function probeImage(path: string, bytes: number): Promise<Probe> {
  const m = await sharp(path).metadata();
  const mime = m.format ? IMAGE_MIME[m.format] : undefined;
  if (!mime || !m.width || !m.height) throw new Error(`Could not probe ${path}: unknown image format.`);
  // EXIF orientations 5 to 8 are stored sideways
  const sideways = (m.orientation ?? 1) >= 5;
  return {
    info: { kind: 'image', mime, bytes, width: sideways ? m.height : m.width, height: sideways ? m.width : m.height },
    hasAudio: false,
    rotation: 0,
    colorSpace: m.space,
    iccProfile: !!m.icc,
  };
}

const normalizeRotation = (deg: number) => ((Math.round(deg / 90) * 90) % 360 + 360) % 360;

function frameRate(r?: string): number | undefined {
  if (!r) return undefined;
  const [n, d] = r.split('/').map(Number);
  const fps = d ? n / d : n;
  return fps > 0 && Number.isFinite(fps) ? Math.round(fps * 1000) / 1000 : undefined;
}

function videoMime(format: FfFormat, v: FfStream, a?: FfStream): string {
  const name = format.format_name;
  if (name.includes('mp4')) return format.tags?.major_brand?.trim() === 'qt' ? 'video/quicktime' : 'video/mp4';
  if (name.includes('webm')) {
    const webm = ['vp8', 'vp9', 'av1'].includes(v.codec_name) && (!a || ['opus', 'vorbis'].includes(a.codec_name));
    return webm ? 'video/webm' : 'video/x-matroska';
  }
  if (name === 'mpegts') return 'video/mp2t';
  if (name === 'avi') return 'video/x-msvideo';
  return `video/${name.split(',')[0]}`;
}

/** Reads the top-level boxes of an MP4/MOV file and reports whether moov comes before mdat. */
function moovBeforeMdat(path: string): boolean | undefined {
  const fd = openSync(path, 'r');
  try {
    const size = statSync(path).size;
    const head = Buffer.alloc(16);
    let pos = 0;
    while (pos + 8 <= size) {
      readSync(fd, head, 0, 16, pos);
      let len = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      if (len === 1) len = Number(head.readBigUInt64BE(8));
      else if (len === 0) len = size - pos;
      if (len < 8) return undefined;
      pos += len;
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}
