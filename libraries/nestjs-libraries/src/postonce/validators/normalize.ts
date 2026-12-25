import { createHash } from 'crypto';
import type { VariantInput } from './types';

const URL = /https?:\/\/[^\s<>"']+/g;
// A tag needs at least one letter (#1 is not a hashtag) and a lead that is not part of a word or a link.
const HASHTAG = /(^|[^\p{L}\p{N}_&/?=#.:])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu;
const MENTION = /(^|[^\p{L}\p{N}_.])@([A-Za-z0-9_.]+)/gu;

export const findUrls = (text: string) => Array.from(text.matchAll(URL), (m) => m[0].replace(/[.,;:!?)]+$/, ''));

/** Same length as the input with links blanked, so tag and mention scans never look inside a URL. */
const maskUrls = (text: string) => text.replace(URL, (u) => ' '.repeat(u.length));

const tagMatches = (text: string) => Array.from(maskUrls(text).matchAll(HASHTAG));

export const findHashtags = (text: string) => tagMatches(text).map((m) => m[2]);
export const findMentions = (text: string) =>
  Array.from(maskUrls(text).matchAll(MENTION), (m) => m[2].replace(/\.$/, ''));

/**
 * Removes the given [start, end) spans and the one space that separated each from the text before it.
 * Nothing else in the text changes (AR-0.2: only the reported edit happens).
 */
export function removeSpans(text: string, spans: [number, number][]): string {
  let out = text;
  for (const [start, end] of [...spans].sort((a, b) => b[0] - a[0])) {
    let s = start;
    let e = end;
    if (s > 0 && /[ \t]/.test(out[s - 1])) s--;
    else if (/[ \t]/.test(out[e] ?? '')) e++;
    out = out.slice(0, s) + out.slice(e);
  }
  return out;
}

export function removeHashtags(text: string): string {
  const spans = tagMatches(text).map((m): [number, number] => {
    const start = m.index! + m[1].length;
    return [start, start + 1 + m[2].length];
  });
  return removeSpans(text, spans);
}

export function removeUrls(text: string, urls: string[]): string {
  const spans: [number, number][] = [];
  let from = 0;
  for (const u of urls) {
    const i = text.indexOf(u, from);
    if (i >= 0) {
      spans.push([i, i + u.length]);
      from = i + u.length;
    }
  }
  return removeSpans(text, spans);
}

/** Case and whitespace insensitive form used for duplicate checks (ALL-1, ALL-5). */
export const normalizeText = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Hash of a variant's text and media, compared against what the account published recently (ALL-5). */
export function contentHash(v: Pick<VariantInput, 'caption' | 'media'>): string {
  const media = v.media.map((m) => `${m.kind}:${m.bytes}:${m.width}x${m.height}:${m.durationSec ?? ''}`).join('|');
  return createHash('sha256').update(normalizeText(v.caption)).update('\0').update(media).digest('hex');
}
