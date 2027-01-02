import { HttpException } from '@nestjs/common';
import sharp from 'sharp';
import { getProfile } from '../profiles';
import type { FormatId } from '../profiles/profile.schema';
import { EPS } from '../validators/validate';

/** What a provider says about the pictures of a post made in the Calendar; the numbers come from the profile (D-220). */
export interface PictureRules {
  platform: string;
  format: FormatId;
}

/** EXIF orientations from 5 on lie on their side. */
const LYING = 5;
/** the made JPEG: as good as the eye needs, and well under the limits */
const QUALITY = 90;

/** Why a picture was not prepared, in words for the person. */
export class PictureStop extends HttpException {}

/** A picture is opened in memory, four bytes for each pixel, on a machine that does everything else too. Phones make up to 48 million. */
const MAX_PIXELS = 50_000_000;
/** requests that wait for their next picture; each one waits with one picture only */
const MOST_WAITING = 20;

let waiting = 0;
let last: Promise<unknown> = Promise.resolve();

/** All pictures of one request together, waiting included: the web server in front gives up after 60 seconds, while the request would go on and post. */
const REQUEST_MS = 40_000;
/** one picture, at most */
const READ_MS = 20_000;

export const picturesUntil = () => Date.now() + REQUEST_MS;

const tooLong = () => new PictureStop('Preparing the pictures took too long. Try again in a minute, or with fewer or smaller pictures.', 503);

/** For what is done after a picture is ready, such as storing it. */
export function stopAfter(until: number) {
  if (Date.now() >= until) throw tooLong();
}

/** One picture at a time in this process, whoever asks. */
async function inTurn<T>(until: number, run: (readMs: number) => Promise<T>): Promise<T> {
  stopAfter(until);
  if (waiting >= MOST_WAITING) throw new PictureStop('Many pictures are being prepared right now. Try again in a minute.', 503);
  waiting++;
  let began = false;
  let gone = false;
  const turn = last.then(async () => {
    if (gone) throw tooLong();
    began = true;
    try {
      // a second more than is left: the total ends first then, and says why
      return await run(Math.min(READ_MS, until - Date.now() + 1_000));
    } finally {
      waiting--;
    }
  });
  // one that began is waited for until it really ends, whoever gave up on it: it still has its memory
  last = turn.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      gone = true;
      if (!began) waiting--;
      reject(tooLong());
    }, until - Date.now());
  });
  try {
    return await Promise.race([turn, late]);
  } finally {
    clearTimeout(timer!);
  }
}

/** What a file contains by its first bytes, whatever it is called. Nothing else is given to the picture library: a drawing (SVG) can keep it busy for minutes. */
function kindOf(file: Buffer) {
  if (file.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
  if (file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (file.toString('latin1', 0, 4) === 'RIFF' && file.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return file.toString('latin1', 0, 4) === 'GIF8' ? 'gif' : null;
}

const isVideo = (path: string) => /\.(mp4|mov)($|\?)/i.test(path);

function rulesOf({ platform, format }: PictureRules) {
  const profile = getProfile(platform);
  const formats = profile?.formats as Record<string, { images?: Record<string, { value: unknown } | undefined> }> | undefined;
  const images = formats?.[format]?.images;
  const number = (key: string) => (typeof images?.[key]?.value === 'number' ? (images[key]!.value as number) : undefined);
  return {
    name: profile?.displayName ?? platform,
    mimeTypes: (images?.mimeTypes?.value as string[] | undefined) ?? [],
    maxBytes: number('maxBytes') ?? Infinity,
    aspectMin: number('aspectMin') ?? 0,
    aspectMax: number('aspectMax') ?? Infinity,
    maxWidth: number('maxWidth'),
    example: number('recommendedWidth') && number('recommendedHeight') ? ` (for example ${number('recommendedWidth')} x ${number('recommendedHeight')})` : '',
  };
}

type Rules = ReturnType<typeof rulesOf>;
type Read = (path: string, ms: number) => Promise<Buffer>;

const noGif = ({ name }: Rules) => `${name} does not take GIFs. Use a picture or a video.`;

const goesOutAsItIs = ({ mimeTypes, maxBytes }: Rules, file: Buffer, format?: string) => mimeTypes.includes(`image/${format}`) && file.length <= maxBytes;

const tooLarge = ({ example }: Rules, width: number, height: number) =>
  width * height > MAX_PIXELS ? `is too large to prepare (${width} x ${height}). Make it smaller${example} and add it again.` : null;

/** Only the head of the file: nothing is opened yet, so the limit is ours to check. */
async function sizeOf(r: Rules, file: Buffer, which: string) {
  const kind = kindOf(file);
  if (kind === 'gif') throw new PictureStop(noGif(r), 400);
  if (!kind) throw new PictureStop(`${which} is not a JPEG, PNG or WebP picture. Save it as a JPEG and add it again.`, 400);
  return sharp(file, { limitInputPixels: false }).metadata();
}

/** Why the platform would refuse a picture, in words for the person; null when nothing is known against it. */
export async function pictureProblem(rules: PictureRules, paths: string[], read: Read, until: number): Promise<string | null> {
  const r = rulesOf(rules);
  const { name, aspectMin, aspectMax, example } = r;
  for (const [i, path] of paths.entries()) {
    if (isVideo(path)) continue;
    if (/\.gif($|\?)/i.test(path)) return noGif(r);
    let size: { width: number; height: number; large: string | null } | null;
    try {
      size = await inTurn(until, async (ms) => {
        const file = await read(path, ms);
        const { width, height, format, orientation } = await sizeOf(r, file, `Picture ${i + 1}`);
        const [w, h] = (orientation ?? 1) >= LYING ? [height, width] : [width, height];
        return { width: w, height: h, large: goesOutAsItIs(r, file, format) ? null : tooLarge(r, w, h) };
      });
    } catch (err) {
      if (err instanceof PictureStop) return err.message;
      // what cannot be read here is left to the platform
      size = null;
    }
    if (!size?.width || !size.height) continue;
    if (size.large) return `Picture ${i + 1} ${size.large}`;
    // the pictures after the first are cropped by the platform to the shape of the first
    if (i > 0) continue;
    const shape = size.width / size.height;
    if (shape < aspectMin - EPS) return `Picture ${i + 1} is too tall for ${name}. It may be at most ${+(1 / aspectMin).toFixed(2)} times as high as wide${example}. Crop it and add it again.`;
    if (shape > aspectMax + EPS) return `Picture ${i + 1} is too wide for ${name}. It may be at most ${aspectMax} times as wide as high. Crop it and add it again.`;
  }
  return null;
}

/** The picture as a JPEG the platform takes, or null when it can go out as it is. Nothing is cut off. */
export async function asTakenJpeg(rules: PictureRules, path: string, read: Read, until: number): Promise<Buffer | null> {
  const r = rulesOf(rules);
  if (isVideo(path) || !r.mimeTypes.includes('image/jpeg')) return null;
  return inTurn(until, async (ms) => {
    const file = await read(path, ms);
    const { width, height, format } = await sizeOf(r, file, 'A picture');
    if (goesOutAsItIs(r, file, format)) return null;
    const large = tooLarge(r, width, height);
    if (large) throw new PictureStop(`A picture ${large}`, 400);
    return sharp(file, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize({ width: r.maxWidth, withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: QUALITY })
      .toBuffer();
  });
}
