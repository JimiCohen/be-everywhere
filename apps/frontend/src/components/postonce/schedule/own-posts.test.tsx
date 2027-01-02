import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OwnPostList } from './own-posts.component';

const post = { id: '1', text: 'Planting day in Kenya', picture: 'https://cdn.example/one.jpg', at: '2026-12-30T09:00:00.000Z', permalink: 'https://www.threads.com/@owner.handle/post/T1' };
const html = (posts: (typeof post | (Omit<typeof post, 'picture' | 'permalink'> & { picture: null; permalink: null }))[]) => renderToStaticMarkup(<OwnPostList posts={posts} platformName="Threads" />);

describe('D-209 the posts that are on an account', () => {
  it('shows the words, the picture, the time and a link to each post', () => {
    const page = html([post]);
    expect(page).toContain('Planting day in Kenya');
    expect(page).toContain('src="https://cdn.example/one.jpg"');
    expect(page).toContain('2026');
    expect(page).toMatch(/href="https:\/\/www\.threads\.com[^"]+"[^>]*>Open on Threads/);
  });

  it('says so when a post has no words, and when there are no posts', () => {
    const page = html([{ ...post, text: '', picture: null, permalink: null }]);
    expect(page).toContain('No words');
    expect(page).not.toMatch(/<img|href/);
    expect(html([])).toContain('Threads lists no posts for this account.');
  });
});
