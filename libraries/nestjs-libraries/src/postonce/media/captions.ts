import { join } from 'path';
import sharp from 'sharp';

/**
 * Burned-in captions (ALL-12): each cue becomes a transparent PNG placed at the bottom of the
 * profile's safe zone, overlaid by FFmpeg during its time. Text is never shortened: a cue that does not
 * fit at a readable size is refused whole.
 */

export interface CaptionCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface SafeZone {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of a frame no platform interface covers, in whole pixels, rounded inward. */
export function safeBox(width: number, height: number, zone: SafeZone): Box {
  const x = Math.ceil(width * zone.left);
  const y = Math.ceil(height * zone.top);
  return { x, y, width: Math.floor(width * (1 - zone.right)) - x, height: Math.floor(height * (1 - zone.bottom)) - y };
}

// Typography, as fractions of the frame height: a design choice, not a platform limit.
const FONT_SHARE = 0.032;
const MIN_FONT_SHARE = 0.018;
const SHRINK = 0.85;
const PLATE_PADDING = 0.4; // of the font size
const PLATE_ALPHA = 0.6;

export interface Overlay extends Box {
  path: string;
  startSec: number;
  endSec: number;
}

const escapeMarkup = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function renderText(text: string, size: number, width: number) {
  return sharp({
    text: {
      text: `<span foreground="white">${escapeMarkup(text)}</span>`,
      font: `sans bold ${size}`,
      width,
      align: 'centre',
      wrap: 'word-char',
      rgba: true,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
}

/**
 * One PNG per cue, sized and placed inside the safe box. Returns a message instead when a cue is outside
 * the video or cannot fit.
 */
export async function captionOverlays(
  cues: CaptionCue[],
  frame: { width: number; height: number; durationSec: number },
  zone: SafeZone,
  dir: string,
  name: string,
): Promise<{ overlays: Overlay[] } | { message: string }> {
  const box = safeBox(frame.width, frame.height, zone);
  const overlays: Overlay[] = [];
  for (const [i, cue] of cues.entries()) {
    if (!cue.text.trim()) return { message: `Caption ${i + 1} is empty.` };
    if (!(cue.startSec >= 0 && cue.endSec > cue.startSec && cue.endSec <= frame.durationSec + 0.05))
      return { message: `Caption ${i + 1} runs from ${cue.startSec} s to ${cue.endSec} s, outside the ${frame.durationSec} s video.` };

    let size = Math.round(frame.height * FONT_SHARE);
    const min = Math.round(frame.height * MIN_FONT_SHARE);
    let fitted: { png: Buffer; w: number; h: number; pad: number } | null = null;
    while (size >= min) {
      const pad = Math.round(size * PLATE_PADDING);
      const { data, info } = await renderText(cue.text, size, box.width - 2 * pad);
      if (info.width + 2 * pad <= box.width && info.height + 2 * pad <= box.height) {
        fitted = { png: data, w: info.width + 2 * pad, h: info.height + 2 * pad, pad };
        break;
      }
      size = Math.floor(size * SHRINK);
    }
    if (!fitted)
      return { message: `Caption ${i + 1} ("${cue.text.trim().slice(0, 40)}...") does not fit the safe zone at a readable size. Split it into shorter cues; nothing is cut automatically.` };

    const path = join(dir, `${name}.cue${i + 1}.png`);
    await sharp({ create: { width: fitted.w, height: fitted.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: PLATE_ALPHA } } })
      .composite([{ input: fitted.png, left: fitted.pad, top: fitted.pad }])
      .png()
      .toFile(path);
    overlays.push({
      path,
      startSec: cue.startSec,
      endSec: cue.endSec,
      width: fitted.w,
      height: fitted.h,
      x: box.x + Math.floor((box.width - fitted.w) / 2),
      y: box.y + box.height - fitted.h,
    });
  }
  return { overlays };
}
