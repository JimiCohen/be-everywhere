import { describe, expect, it } from 'vitest';
import { countText } from './count';

describe('countText', () => {
  it('BS-1 counts a family emoji as one grapheme', () => {
    expect(countText('👨‍👩‍👧‍👦', 'graphemes')).toBe(1);
    expect(countText('👨‍👩‍👧‍👦', 'utf16')).toBe(11);
  });

  it('BS-1 counts UTF-8 bytes', () => {
    expect(countText('é', 'utf8-bytes')).toBe(2);
    expect(countText('🌳', 'utf8-bytes')).toBe(4);
  });

  it('X-1 weights URLs as 23 and emoji as 2', () => {
    expect(countText('hi https://example.com/a/very/long/path/that/goes/on', 'x-weighted')).toBe(3 + 23);
    expect(countText('🌳', 'x-weighted')).toBe(2);
  });

  it('TH-1 emoji-bytes counts emoji as bytes and everything else as 1', () => {
    expect(countText('🌳', 'emoji-bytes')).toBe(4);
    expect(countText('é木a', 'emoji-bytes')).toBe(3);
  });

  it('counts code points', () => {
    expect(countText('🌳a', 'codepoints')).toBe(2);
  });
});
