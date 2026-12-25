import twitterText from 'twitter-text';
import type { CountUnit } from '../profiles/profile.schema';

// Intl.Segmenter exists in every Node we run; the apps compile against an older `lib`, so it is typed here.
type GraphemeSegmenter = { segment(text: string): Iterable<{ segment: string }> };
const { Segmenter } = Intl as unknown as { Segmenter: new (locale: undefined, opts: { granularity: 'grapheme' }) => GraphemeSegmenter };
const segmenter = new Segmenter(undefined, { granularity: 'grapheme' });

/** Length of a text in the unit a platform counts in (profile `caption.counting`). */
export function countText(text: string, unit: CountUnit): number {
  switch (unit) {
    case 'x-weighted':
      return twitterText.parseTweet(text).weightedLength;
    case 'graphemes': {
      let n = 0;
      for (const _ of segmenter.segment(text)) n++;
      return n;
    }
    case 'emoji-bytes': {
      let n = 0;
      for (const { segment } of segmenter.segment(text))
        n += /\p{Extended_Pictographic}/u.test(segment) ? Buffer.byteLength(segment, 'utf8') : 1;
      return n;
    }
    case 'utf8-bytes':
      return Buffer.byteLength(text, 'utf8');
    case 'codepoints':
      return Array.from(text).length;
    case 'utf16':
      return text.length;
  }
}
