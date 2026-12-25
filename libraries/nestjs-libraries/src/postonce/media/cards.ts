import {
  createWriteStream,
  existsSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'fs';
import { join } from 'path';
import sharp from 'sharp';
import PDFDocument from 'pdfkit';
import { getProfile } from '../profiles';
import type { FormatId } from '../profiles/profile.schema';
import { strategyFor } from '../profiles/strategy';
import type { Change, Issue } from '../validators/types';
import { probeMedia } from './ffmpeg';
import { formatsFor, rulesFor, targetSize } from './plan';
import { renderRendition, RenditionResult } from './render';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Media made from something that is not a single picture: a quote card from text (ALL-13) and a PDF
 * document from several pictures (AR-4.11, LI-12). Text is used exactly as written; pictures are
 * padded, never cropped. Both are checked against the profile before they count as ready.
 */

/** The text as Pango markup that draws exactly these characters (nothing in it is read as markup). */
export const cardMarkup = (t: string, color: string) =>
  `<span foreground="${color}">${t
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')}</span>`;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SHRINK = 0.9;

interface CardStyle {
  background: string;
  color: string;
  font: string;
  marginShare: number;
  maxFontShare: number;
  minFontShare: number;
  cardWidth: number;
  cardHeight: number;
}

const block = (ruleId: string, message: string): RenditionResult => ({
  status: 'needs_attention',
  changes: [],
  issues: [{ ruleId, severity: 'block', message }],
});

/**
 * A quote card for a picture format: the text on a plain card at the format's recommended size, then
 * made into a normal checked rendition of that format.
 */
export async function quoteCard(
  text: string,
  platform: string,
  format: string,
  outDir: string
): Promise<RenditionResult> {
  const profile = getProfile(platform);
  if (!profile) return block('AR-4.9', `No profile for ${platform}.`);
  if (!text.trim())
    return block('ALL-13', 'There is no text to put on a card.');
  if (CONTROL.test(text))
    return block(
      'ALL-13',
      'The text has invisible control characters; remove them and try again.'
    );
  const style = strategyFor(platform)['ALL-13'] as unknown as CardStyle & {
    grade?: string;
  };
  if (!style?.grade)
    return block('ALL-13', 'Quote cards are switched off for this platform.');
  if (!formatsFor('image', profile).applicable.includes(format as FormatId))
    return block(
      'ALL-13',
      `${profile.displayName} ${format} does not take a picture, so no card is made.`
    );
  const rules = rulesFor(profile.formats[format as FormatId]!, 'image')!;
  const rw = rules.recommendedWidth?.value ?? style.cardWidth;
  const rh = rules.recommendedHeight?.value ?? style.cardHeight;
  const { width, height } = targetSize({ width: rw, height: rh }, rules, {
    even: false,
  });

  const margin = Math.round(Math.min(width, height) * style.marginShare);
  const box = { width: width - 2 * margin, height: height - 2 * margin };
  let size = Math.round(height * style.maxFontShare);
  const min = Math.round(height * style.minFontShare);
  let fitted: { data: Buffer; w: number; h: number } | undefined;
  while (size >= min) {
    const { data, info } = await sharp({
      text: {
        text: cardMarkup(text.trim(), style.color),
        font: `${style.font} ${size}`,
        width: box.width,
        align: 'centre',
        wrap: 'word',
        rgba: true,
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });
    if (info.width <= box.width && info.height <= box.height) {
      fitted = { data, w: info.width, h: info.height };
      break;
    }
    size = Math.floor(size * SHRINK);
  }
  if (!fitted)
    return block(
      'ALL-13',
      `The text is too long for a readable ${width}x${height} card. Shorten it or skip this platform; nothing is cut automatically.`
    );

  const card = join(
    outDir,
    `quote-card.${platform}.${format}.${Date.now()}.png`
  );
  await sharp({
    create: { width, height, channels: 3, background: style.background },
  })
    .composite([
      {
        input: fitted.data,
        left: Math.round((width - fitted.w) / 2),
        top: Math.round((height - fitted.h) / 2),
      },
    ])
    .png()
    .toFile(card);
  const r = await renderRendition({
    sourcePath: card,
    platform,
    format,
    outDir,
  });
  const made: Change = {
    ruleId: 'ALL-13',
    field: 'media',
    description: `Made a ${width}x${height} quote card from the text, word for word, because ${profile.displayName} ${format} needs a picture.`,
  };
  return { ...r, changes: [made, ...r.changes] };
}

interface PageStyle {
  minPages: number;
  maxPages: number;
  pageWidth: number;
  pageHeights: number[];
  grade?: string;
}

/**
 * Page count of an uncompressed-structure PDF: the page objects counted one by one, and the page
 * tree's own /Count. Both must agree, or the file is not trusted (returns -1).
 */
export function pdfPageCount(pdf: Buffer): number {
  const text = pdf.toString('latin1');
  const objects = (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  const tree =
    /\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/.exec(text) ??
    /\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/.exec(text);
  return tree && Number(tree[1]) === objects ? objects : -1;
}

/**
 * A PDF document carousel from pictures (local paths, in page order). Every page has one picture,
 * padded with a blurred copy to the page ratio. The page size is the playbook's: the taller one when
 * most pictures are portrait.
 */
export async function documentFromPictures(
  paths: string[],
  platform: string,
  format: string,
  outDir: string
): Promise<RenditionResult & { pages?: number; bytes?: number }> {
  const profile = getProfile(platform);
  if (!profile) return block('AR-4.9', `No profile for ${platform}.`);
  const fmt = profile.formats[format as FormatId];
  const where = `${profile.displayName} ${format}`;
  if (
    !fmt ||
    !rulesFor(fmt, 'image')?.mimeTypes.value.includes('application/pdf')
  )
    return block('AR-4.11', `${where} does not take a PDF document.`);
  const id = 'AR-4.11';
  const style = strategyFor(platform)['LI-12'] as unknown as PageStyle;
  if (!style?.grade)
    return block(id, `No page layout is set for ${where} (LI-12).`);
  if (!paths.length) return block(id, 'A document needs at least one picture.');
  const maxPages = fmt.maxPages?.value;
  if (maxPages && paths.length > maxPages)
    return block(
      id,
      `${where} takes at most ${maxPages} pages; ${paths.length} pictures were given. Choose fewer.`
    );

  const probes = [];
  for (const p of paths) {
    const probe = await probeMedia(p);
    if (probe.info.kind !== 'image')
      return block(
        id,
        `Page ${probes.length + 1} is a video; a document takes pictures only.`
      );
    if (((await sharp(p).metadata()).pages ?? 1) > 1)
      return block(
        id,
        `Page ${
          probes.length + 1
        } is an animated picture; a document page must be still.`
      );
    probes.push(probe);
  }
  const portrait = probes.filter((p) => p.info.height > p.info.width).length;
  const W = style.pageWidth;
  const H =
    portrait * 2 > probes.length
      ? Math.max(...style.pageHeights)
      : Math.min(...style.pageHeights);

  const issues: Issue[] = [];
  if (paths.length < style.minPages || paths.length > style.maxPages)
    issues.push({
      ruleId: 'LI-12',
      severity: 'warn',
      message: `${paths.length} pages; the playbook suggests ${style.minPages} to ${style.maxPages}.`,
    });

  const out = join(outDir, `document.${platform}.${format}.${Date.now()}.pdf`);
  const doc = new PDFDocument({
    autoFirstPage: false,
    compress: true,
    info: { Title: '', Producer: BRAND.name, Creator: BRAND.name },
  });
  let padded = 0;
  const ws = createWriteStream(out);
  const done = new Promise<void>((resolve, reject) => {
    ws.on('finish', () => resolve());
    ws.on('error', reject);
    doc.on('error', reject);
    doc.pipe(ws);
  });
  try {
    for (const p of paths) {
      const open = () => sharp(p).rotate().flatten({ background: '#ffffff' });
      const sigma = Math.max(8, Math.round(Math.max(W, H) / 40));
      const bg = await open()
        .resize(W, H, { fit: 'cover' })
        .blur(sigma)
        .toBuffer();
      const fg = await open()
        .resize(W, H, { fit: 'inside' })
        .toBuffer({ resolveWithObject: true });
      if (fg.info.width !== W || fg.info.height !== H) padded++;
      const page = await sharp(bg)
        .composite([{ input: fg.data, gravity: 'centre' }])
        .toColourspace('srgb')
        .jpeg({ quality: 88 })
        .toBuffer();
      doc.addPage({ size: [W, H], margin: 0 });
      doc.image(page, 0, 0, { width: W, height: H });
    }
    doc.end();
    await done;
  } catch (e) {
    // never leave a half-written PDF behind
    ws.destroy();
    if (existsSync(out)) unlinkSync(out);
    throw e;
  }

  // check the file itself before calling it ready
  const bytes = statSync(out).size;
  const pages = pdfPageCount(readFileSync(out));
  const cap = rulesFor(fmt, 'image')!.maxBytes?.value;
  const problems: Issue[] = [];
  if (pages !== paths.length)
    problems.push({
      ruleId: id,
      severity: 'block',
      message: `The PDF has ${pages} pages, not ${paths.length}.`,
    });
  if (maxPages && pages > maxPages)
    problems.push({
      ruleId: id,
      severity: 'block',
      message: `The PDF has ${pages} pages; ${where} takes ${maxPages}.`,
    });
  if (cap && bytes > cap)
    problems.push({
      ruleId: id,
      severity: 'block',
      message: `The PDF is ${bytes} bytes; ${where} takes ${cap}.`,
    });
  if (problems.length) {
    unlinkSync(out);
    return { status: 'failed', changes: [], issues: problems };
  }
  const changes: Change[] = [
    {
      ruleId: 'LI-12',
      field: 'media',
      description: `Made a ${pages}-page PDF, ${W}x${H} pages, one picture per page in your order.`,
    },
    ...(padded
      ? [
          {
            ruleId: 'LI-12',
            field: 'media' as const,
            description: `${padded} picture${
              padded === 1 ? ' was' : 's were'
            } padded with a blurred copy to fit the page; nothing was cropped.`,
          },
        ]
      : []),
  ];
  return { status: 'ready', path: out, changes, issues, pages, bytes };
}
