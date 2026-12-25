import type { FormatId, PlatformProfile } from '../profiles/profile.schema';
import { rulePrefix } from '../profiles/strategy';
import type { MediaInfo } from '../validators/types';

/**
 * The media decision table: which formats can take a file, what file type and size each rendition
 * gets, and what to propose when a video is too long. Pure functions; every number comes from the
 * profile passed in (D-006).
 */

type Format = NonNullable<PlatformProfile['formats'][FormatId]>;
export type ImageRules = NonNullable<Format['images']>;
export type VideoRules = NonNullable<Format['video']>;

export function rulesFor(fmt: Format, kind: 'image'): ImageRules | undefined;
export function rulesFor(fmt: Format, kind: 'video'): VideoRules | undefined;
export function rulesFor(fmt: Format, kind: 'image' | 'video'): ImageRules | VideoRules | undefined;
export function rulesFor(fmt: Format, kind: 'image' | 'video') {
  return kind === 'image' ? fmt.images : fmt.video;
}

/** File extension of every type a rendition can be written as; the image ones are those sharp can write. */
export const EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/tiff': 'tiff',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
};
const ENCODABLE = Object.keys(EXTENSION).filter((m) => m.startsWith('image/'));
const accepts = (list: string[], mime: string) => list.some((a) => a === mime || (a.endsWith('/*') && mime.startsWith(a.slice(0, -1))));

/** Why a format cannot take this kind of media, or null when it can. */
export function skipReason(kind: 'image' | 'video', profile: PlatformProfile, format: string): string | null {
  const fmt = profile.formats[format as FormatId];
  const where = `${profile.displayName} ${format}`;
  if (!fmt) return `${profile.displayName} has no ${format} format.`;
  const rules = rulesFor(fmt, kind);
  if (!rules) return `${where} takes ${fmt.kind === 'text' ? 'text only' : fmt.kind === 'video' ? 'video' : 'pictures'}, not ${kind === 'image' ? 'a picture' : 'a video'}.`;
  if (kind === 'image' && !(rules as ImageRules).mimeTypes.value.some((m) => m.startsWith('image/')))
    return `${where} takes documents (${(rules as ImageRules).mimeTypes.value.join(', ')}), not single pictures.`;
  return null;
}

/** Splits a profile's formats into those that can take this kind of media and those skipped, with the reason (AR-4.9). */
export function formatsFor(kind: 'image' | 'video', profile: PlatformProfile) {
  const applicable: FormatId[] = [];
  const skipped: { format: FormatId; reason: string }[] = [];
  for (const format of Object.keys(profile.formats) as FormatId[]) {
    const reason = skipReason(kind, profile, format);
    if (reason) skipped.push({ format, reason });
    else applicable.push(format);
  }
  return { applicable, skipped };
}

/** File type for an image rendition: keep the source type if the format takes it and it can be written, else JPEG if taken, else the first writable type taken (AR-4.3). */
export function outputImageMime(sourceMime: string, rules: ImageRules): string | null {
  const list = rules.mimeTypes.value;
  if (accepts(list, sourceMime) && ENCODABLE.includes(sourceMime)) return sourceMime;
  if (accepts(list, 'image/jpeg')) return 'image/jpeg';
  return ENCODABLE.find((m) => accepts(list, m)) ?? null;
}

export interface TargetSize {
  width: number;
  height: number;
  /** true when the picture is padded (never cropped) to reach an allowed ratio */
  pad: boolean;
}

export type SizeRules = Pick<ImageRules & VideoRules, 'aspectMin' | 'aspectMax' | 'minWidth' | 'maxWidth' | 'recommendedWidth' | 'recommendedHeight'> & {
  maxPixels?: ImageRules['maxPixels'];
};

/** Ratio search tolerance: tighter than the validator's, so a snapped size always passes it. */
const RATIO_EPS = 0.0005;

/**
 * Size of a rendition: the source ratio clamped into the allowed range (padding, never cropping),
 * scaled down toward the recommended size and under the maximums, up to the minimum width.
 * The recommended size is a box in the picture's own orientation (a 1280x720 box holds a portrait
 * video as 720x1280). `aspect` forces one ratio, for carousel items that must match slide 1 (AR-4.4).
 */
export function targetSize(src: { width: number; height: number }, rules: SizeRules, opts: { even: boolean; aspect?: number }): TargetSize {
  const bounds = ratioBounds(rules, opts.aspect);
  const ar = src.width / src.height;
  const t = Math.min(Math.max(ar, bounds.lo), bounds.hi);
  const pad = Math.abs(t - ar) / ar > 1e-6;
  // canvas holding the whole source at ratio t
  const cw = t < ar ? src.width : src.height * t;
  const ch = t < ar ? src.width / t : src.height;

  let s = 1;
  let rw = rules.recommendedWidth?.value;
  let rh = rules.recommendedHeight?.value;
  if (rw && rh && (rw > rh) !== (cw > ch) && rw !== rh) [rw, rh] = [rh, rw];
  if (rw) s = Math.min(s, rw / cw);
  if (rh) s = Math.min(s, rh / ch);
  if (rules.maxWidth) s = Math.min(s, rules.maxWidth.value / cw);
  if (rules.maxPixels) s = Math.min(s, Math.sqrt(rules.maxPixels.value / (cw * ch)));
  if (rules.minWidth && cw * s < rules.minWidth.value) s = rules.minWidth.value / cw;

  if (!pad && s === 1 && (!opts.even || (src.width % 2 === 0 && src.height % 2 === 0)))
    return { width: src.width, height: src.height, pad: false };
  return { ...snap(cw * s, t, rules, opts.even, bounds), pad };
}

/** Allowed width/height range: the profile's, or one fixed ratio for carousel items. */
export const ratioBounds = (rules: SizeRules, aspect?: number) => ({
  lo: aspect ?? rules.aspectMin?.value ?? 0,
  hi: aspect ?? rules.aspectMax?.value ?? Infinity,
});

/**
 * Whole-pixel size near `width` at ratio t that stays inside the ratio bounds and the width and pixel
 * limits. Even sides for video (4:2:0 chroma).
 */
export function snap(width: number, t: number, rules: SizeRules, even: boolean, bounds = ratioBounds(rules)): { width: number; height: number } {
  const step = even ? 2 : 1;
  const round = (n: number) => Math.max(step, Math.round(n / step) * step);
  const base = round(width);
  for (let i = 0; i < 400; i++) {
    const w = base + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * step;
    if (w <= 0) continue;
    if (rules.minWidth && w < rules.minWidth.value) continue;
    if (rules.maxWidth && w > rules.maxWidth.value) continue;
    const h = round(w / t);
    const r = w / h;
    if (r < bounds.lo - RATIO_EPS || r > bounds.hi + RATIO_EPS) continue;
    if (rules.maxPixels && w * h > rules.maxPixels.value) continue;
    return { width: w, height: h };
  }
  // no fit nearby: the plain rounding; the post-render check reports it if it breaks a limit
  return { width: base, height: round(base / t) };
}

export interface DurationPart {
  startSec: number;
  endSec: number;
}

/** What the owner can choose when a video does not fit a format's duration range (AR-4.6). */
export interface DurationProposal {
  ruleId: string;
  durationSec: number;
  minSec?: number;
  maxSec?: number;
  options: { kind: 'cut' | 'split'; parts: DurationPart[] }[];
  message: string;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Null when the video fits; otherwise a proposal. Nothing is ever trimmed without the owner's choice. */
export function proposeDuration(info: MediaInfo, profile: PlatformProfile, format: string): DurationProposal | null {
  const rules = profile.formats[format as FormatId]?.video;
  if (!rules || info.kind !== 'video' || info.durationSec === undefined) return null;
  const d = info.durationSec;
  const min = rules.minDurationSec?.value;
  const max = rules.maxDurationSec?.value;
  const ruleId = `${rulePrefix(profile.platform)}-F-${format}`;
  const where = `${profile.displayName} ${format}`;
  if (min !== undefined && d < min)
    return { ruleId, durationSec: d, minSec: min, maxSec: max, options: [], message: `The video is ${d} s; ${where} needs at least ${min} s. Choose a longer clip; nothing is added automatically.` };
  if (max === undefined || d <= max) return null;

  const options: DurationProposal['options'] = [{ kind: 'cut', parts: [{ startSec: 0, endSec: max }] }];
  const n = Math.ceil(d / max);
  const len = d / n;
  if (min === undefined || len >= min)
    options.push({ kind: 'split', parts: Array.from({ length: n }, (_, i) => ({ startSec: r3(i * len), endSec: r3(i === n - 1 ? d : (i + 1) * len) })) });
  return {
    ruleId,
    durationSec: d,
    minSec: min,
    maxSec: max,
    options,
    message: `The video is ${d} s; ${where} takes at most ${max} s. Choose a cut or a split into ${n} parts; nothing is trimmed automatically.`,
  };
}
