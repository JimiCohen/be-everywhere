import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { missingChoice } from './posting-screens';
import { YouTubePosting } from './youtube-posting.component';

describe('D-204 the YouTube posting screen', () => {
  it('YT-9 names the channel, chooses nothing, and links the rules the person agrees to', () => {
    const html = renderToStaticMarkup(<YouTubePosting options={{ channel: 'Eco Champions' }} choices={{}} onChange={() => undefined} />);
    expect(html).toContain('Eco Champions');
    expect(html.match(/<option value="" selected="">Choose/g)).toHaveLength(2);
    expect(html).toContain('community-guidelines');
    expect(html).not.toContain('checked');
  });

  it('YT-9 says what is missing, one thing after the other', () => {
    const missing = (choices: Record<string, unknown>) => missingChoice('youtube', choices);
    expect(missing({})).toMatch(/title/);
    expect(missing({ title: 'A' })).toMatch(/who can see/);
    expect(missing({ title: 'A', type: 'public' })).toMatch(/made for kids/);
    expect(missing({ title: 'A', type: 'public', selfDeclaredMadeForKids: 'no' })).toBeNull();
  });
});
