import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { missingChoice } from './posting-screens';
import { ThreadsPosting } from './threads-posting.component';

const words = (options: Record<string, unknown>) =>
  renderToStaticMarkup(<ThreadsPosting options={options} choices={{}} onChange={() => undefined} />).replace(/<[^>]+>/g, '');

describe('D-203 the Threads posting screen', () => {
  it('TH-7 names the account and the daily count, the count only when Threads gave it', () => {
    expect(words({ username: 'owner.handle', used: 3, limit: 250 })).toBe('Posting to @owner.handle. Posts through apps in the last 24 hours: 3 of 250.');
    expect(words({ username: 'owner.handle', used: null, limit: null })).toBe('Posting to @owner.handle.');
  });

  it('D-203 asks for no choice', () => {
    expect(missingChoice('threads', undefined)).toBeNull();
  });
});
