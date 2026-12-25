import { join } from 'path';
import { rmSync } from 'fs';
import sharp from 'sharp';
import type { PlatformStrategy } from '../validators/types';
import { Box } from './captions';
import { ffmpeg } from './ffmpeg';
import { ratioBounds, SizeRules } from './plan';

/**
 * Reframing (ALL-14). The engine never crops on its own: it pads, and offers a crop the owner can
 * approve. The offer is placed around the busiest part of the picture as sharp's "attention" strategy
 * sees it (skin tones, saturation, contrast). That is not face or subject detection, and the message
 * says so.
 */

export interface ReframeSuggestion {
  ruleId: 'ALL-14';
  /** width / height of the suggested crop */
  ratio: number;
  /** in the source's displayed pixels; pass it back as the target's `crop` to apply it */
  crop: Box;
  message: string;
}

/** The ratio worth offering: the nearest allowed one when the picture would be padded, else the playbook's ratio for this format. */
export function reframeRatio(src: { width: number; height: number }, rules: SizeRules, format: string, strategy: PlatformStrategy, aspect?: number): number | undefined {
  const rule = strategy['ALL-14'] as { grade?: string; minChange?: number; formatRatios?: Record<string, number> } | undefined;
  if (!rule?.grade) return undefined;
  const ar = src.width / src.height;
  const { lo, hi } = ratioBounds(rules, aspect);
  if (ar < lo || ar > hi) return Math.min(Math.max(ar, lo), hi);
  const wanted = rule.formatRatios?.[format];
  if (wanted && wanted >= lo && wanted <= hi && Math.abs(wanted - ar) / ar > (rule.minChange ?? 0)) return wanted;
  return undefined;
}

/** The largest box of ratio r inside w x h. */
export const boxAt = (w: number, h: number, r: number) => (r < w / h ? { width: Math.round(h * r), height: h } : { width: w, height: Math.round(w / r) });

/** Suggests a crop of ratio r around the busiest area of a picture (or a video frame at `atSec`). */
export async function suggestCrop(path: string, kind: 'image' | 'video', src: { width: number; height: number }, r: number, dir: string, atSec = 0): Promise<ReframeSuggestion> {
  let frame = path;
  let still: string | undefined;
  if (kind === 'video') {
    still = join(dir, `reframe-${Date.now()}-${Math.round(Math.random() * 1e6)}.png`);
    await ffmpeg(['-ss', String(atSec), '-i', path, '-frames:v', '1', '-f', 'image2', still]);
    frame = still;
  }
  try {
    const { width, height } = boxAt(src.width, src.height, r);
    const { info } = await sharp(frame).rotate().resize(src.width, src.height, { fit: 'fill' }).toBuffer().then((b) =>
      sharp(b).resize(width, height, { fit: 'cover', position: 'attention' }).toBuffer({ resolveWithObject: true }),
    );
    const x = Math.min(src.width - width, Math.abs(info.cropOffsetLeft ?? 0));
    const y = Math.min(src.height - height, Math.abs(info.cropOffsetTop ?? 0));
    return {
      ruleId: 'ALL-14',
      ratio: r,
      crop: { x, y, width, height },
      message: `A ${width}x${height} crop at ratio ${r.toFixed(2)} is offered instead of padding. It is placed around the busiest part of the picture (no face detection), so check it before approving; nothing is cropped until you do.`,
    };
  } finally {
    if (still) rmSync(still, { force: true });
  }
}

/** Why an owner crop cannot be used, or undefined when it fits inside the picture. */
export function cropProblem(crop: Box, src: { width: number; height: number }): string | undefined {
  const ok = [crop.x, crop.y, crop.width, crop.height].every(Number.isInteger) && crop.x >= 0 && crop.y >= 0 && crop.width > 0 && crop.height > 0;
  if (!ok || crop.x + crop.width > src.width || crop.y + crop.height > src.height)
    return `The chosen crop ${crop.width}x${crop.height} at (${crop.x}, ${crop.y}) is outside the ${src.width}x${src.height} picture.`;
  return undefined;
}
