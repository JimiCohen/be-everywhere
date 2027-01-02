import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BestPostRow } from './best-posts.component';
import { notThereYet, savedWords, whereWords, type BestPost } from './best-posts';

const channels = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, name: id, platformName: id.toUpperCase() }));
const post: BestPost = {
  id: '1', text: 'Words', picture: null, at: null, permalink: null, files: false, numbers: [{ name: 'views', count: 1200 }], rank: 1200,
  where: [
    { integrationId: 'a', status: 'posted', permalink: 'https://a.example/1' },
    { integrationId: 'b', status: 'waiting', permalink: null },
    { integrationId: 'c', status: 'looks_like', permalink: null },
    { integrationId: 'd', status: 'missing', permalink: null },
    { integrationId: 'e', status: 'unknown', permalink: null },
    { integrationId: 'f', status: 'looks_waiting', permalink: null },
  ],
};
const html = (over: Partial<BestPost> = {}, saved?: string[]) => renderToStaticMarkup(<BestPostRow post={{ ...post, ...over }} channels={channels} platformName="YouTube" busy={false} saved={saved} onUse={async () => undefined} />);

describe('D-228 the Best posts page', () => {
  it('one click is enough: the channels where the post is not known to be are chosen', () => {
    expect(notThereYet(post)).toEqual(['d', 'e']);
    const out = html();
    expect(out.match(/checked=""/g)).toHaveLength(2);
    expect(out).toContain('Use it on these 2 channels');
    expect(out).toContain('1,200 views');
  });

  it('AR-0.3 a guess is called a guess, and "not known" is not called missing', () => {
    expect(whereWords('looks_like', 'X')).toMatch(/^Looks like/);
    expect(whereWords('unknown', 'X')).toMatch(/cannot see/);
    expect(whereWords('missing', 'X')).toBe('Not among the latest posts X shows us');
  });

  it('a post without words has no button, and one without numbers shows no zero', () => {
    expect(html({ text: ' ' })).not.toContain('<button');
    const out = html({ numbers: [] });
    expect(out).toContain('YouTube gives no numbers for this post');
    expect(out).not.toMatch(/\b0\b views/);
    expect(html({ numbers: [], unread: true })).toContain('could not be read now');
  });

  it('what is missing in the draft is said: same words, no version, files left behind', () => {
    expect(savedWords({ adapted: true, notWritten: [], filesLeft: false }, 2)).toEqual(['Saved as a draft for 2 channels. Nothing is scheduled.', expect.stringMatching(/poll.*may be missing.*original/)]);
    expect(savedWords({ adapted: false, notWritten: [], filesLeft: true }, 1)).toHaveLength(4);
    expect(savedWords({ adapted: true, notWritten: ['X · me'], filesLeft: false }, 2).join()).toContain('X · me');
  });

  it('a post that was saved stays so, with no second button', () => {
    const out = html({}, ['Saved as a draft for 2 channels.']);
    expect(out).toContain('Saved as a draft for 2 channels.');
    expect(out).not.toContain('<button');
  });
});
