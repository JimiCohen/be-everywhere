import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { BestPostsService } from './best.service';

const WORDS = 'We planted four hundred mangrove seedlings in Kenya this morning with forty neighbours';
const post = (id: string, text = WORDS, over = {}) => ({ id, text, picture: null, at: null, permalink: `https://m.example/${id}`, files: false, numbers: [{ name: 'favourites', count: 3 }], rank: 3, ...over });
const channel = (id: string, over = {}) => ({ id, name: `${id} name`, platformName: id.toUpperCase(), canPublish: true, ready: true, ownPosts: true, ...over });
const sent = (integrationId: string, composedPostId: string, over = {}) => ({ integrationId, state: 'verified', externalId: null, permalink: null, variant: { composedPostId, fields: { caption: 'Other words', mediaIds: [] } }, ...over });

const setup = (o: { posts?: unknown[]; channels?: unknown[]; lists?: Record<string, unknown[] | Error>; sent?: unknown[]; ai?: boolean; adapt?: unknown } = {}) => {
  const drafts = { create: vi.fn(async () => ({ id: 'd1' })) };
  const compose = { status: () => ({ ai: !!o.ai }), adapt: vi.fn(async () => o.adapt) };
  const schedule = {
    bestPosts: async (org: string) => {
      if (org !== 'org_a') throw new HttpException('This channel has no posts to show here.', 404);
      return { by: 'favourites', posts: o.posts ?? [post('1')] };
    },
    channels: async () => o.channels ?? [channel('ma'), channel('bs'), channel('x', { ownPosts: false })],
    ownPosts: vi.fn(async (_: string, id: string) => {
      const list = o.lists?.[id] ?? [];
      if (list instanceof Error) throw list;
      return list;
    }),
  };
  const repo = { sent: async () => o.sent ?? [] };
  const media = { files: async (_: string, ids: string[]) => ids.filter((id) => id !== 'gone').map((id) => ({ id, path: id })) };
  return { s: new BestPostsService(schedule as never, repo as never, media as never, compose as never, drafts as never), drafts, compose, schedule };
};
const where = async (o: Parameters<typeof setup>[0]) => (await setup(o).s.list('org_a', 'ma')).posts[0].where;
const ask = { postId: '1', integrationIds: ['bs', 'x'], localTime: '2027-02-01T09:00', timeZone: 'Africa/Nairobi' };

describe('D-228 where a good post already went', () => {
  it('a version we sent of the same post is a fact, whatever its words; one that waits is named as waiting', async () => {
    const o = { sent: [sent('ma', 'c1', { externalId: '1' }), sent('bs', 'c1', { permalink: 'https://b.example/9' }), sent('x', 'c1', { state: 'scheduled' })] };
    expect(await where(o)).toEqual([
      { integrationId: 'bs', status: 'posted', permalink: 'https://b.example/9' },
      { integrationId: 'x', status: 'waiting', permalink: null },
    ]);
  });

  it('a post with much the same words is only "looks like", with its link', async () => {
    const shorter = { id: '7', text: 'Four hundred mangrove seedlings planted in Kenya this morning! https://a.example #trees', permalink: 'https://b.example/7' };
    expect(await where({ lists: { bs: [shorter] } })).toContainEqual({ integrationId: 'bs', status: 'looks_like', permalink: 'https://b.example/7' });
    // also among what we sent to a platform that lists nothing
    const ours = sent('x', 'c9', { permalink: 'https://x.example/1', variant: { composedPostId: 'c9', fields: { caption: WORDS } } });
    expect(await where({ sent: [ours] })).toContainEqual({ integrationId: 'x', status: 'looks_like', permalink: 'https://x.example/1' });
  });

  it('one of ours that only waits is never called "there already"', async () => {
    const waits = sent('x', 'c9', { state: 'scheduled', variant: { composedPostId: 'c9', fields: { caption: WORDS } } });
    expect(await where({ sent: [waits] })).toContainEqual({ integrationId: 'x', status: 'looks_waiting', permalink: null });
  });

  it('the same text is a match without one long word in it, and of several alike the closest is named', async () => {
    const same = { id: '7', text: 'Go 🌱 https://a.example', permalink: 'https://b.example/7' };
    expect(await where({ posts: [post('1', 'Go 🌱 https://a.example')], lists: { bs: [same] } })).toContainEqual({ integrationId: 'bs', status: 'looks_like', permalink: 'https://b.example/7' });
    const near = [{ id: '8', text: 'We planted four hundred mangrove seedlings in Uganda', permalink: 'https://b.example/8' }, { id: '9', text: WORDS, permalink: 'https://b.example/9' }];
    expect(await where({ lists: { bs: near } })).toContainEqual({ integrationId: 'bs', status: 'looks_like', permalink: 'https://b.example/9' });
  });

  it('looking where a post went never renews a login of the other channels', async () => {
    const { s, schedule } = setup();
    await s.list('org_a', 'ma');
    expect(schedule.ownPosts).toHaveBeenCalledWith('org_a', 'bs', false);
  });

  it('other words, a few shared ones and posts without words are no match', async () => {
    const other = [{ id: '7', text: 'We planted ideas this morning in a meeting about budgets', permalink: null }, { id: '8', text: '', permalink: null }];
    expect(await where({ lists: { bs: other } })).toContainEqual({ integrationId: 'bs', status: 'missing', permalink: null });
    expect(await where({ posts: [post('1', '')], lists: { bs: other } })).toContainEqual({ integrationId: 'bs', status: 'missing', permalink: null });
    expect(await where({ posts: [post('1', 'Good morning!')], lists: { bs: [{ id: '9', text: 'good morning', permalink: null }] } })).toContainEqual({ integrationId: 'bs', status: 'looks_like', permalink: null });
  });

  it('AR-0.3 a platform that lists nothing, or did not answer, is "not known" and never "missing"', async () => {
    expect(await where({ lists: { bs: new Error('away') } })).toEqual([
      { integrationId: 'bs', status: 'unknown', permalink: null },
      { integrationId: 'x', status: 'unknown', permalink: null },
    ]);
  });

  it('only channels that can take a post are offered, and never the account itself', async () => {
    const { s, schedule } = setup({ channels: [channel('ma'), channel('pi', { canPublish: false }), channel('bs', { ready: false }), channel('li')] });
    expect((await s.list('org_a', 'ma')).channels.map((c) => c.id)).toEqual(['li']);
    expect(schedule.ownPosts).toHaveBeenCalledTimes(1);
  });
});

describe('D-228 using it on other channels', () => {
  it('AR-5.3 without the AI the draft has the same words everywhere and says so; nothing is scheduled', async () => {
    const { s, drafts, compose } = setup();
    expect(await s.reuse('org_a', 'u', 'ma', ask)).toEqual({ id: 'd1', adapted: false, notWritten: [], filesLeft: false });
    expect(drafts.create).toHaveBeenCalledWith('org_a', 'u', { localTime: ask.localTime, timeZone: ask.timeZone, masterCaption: WORDS, mediaIds: [], variants: [{ integrationId: 'bs', caption: WORDS }, { integrationId: 'x', caption: WORDS }] });
    expect(compose.adapt).not.toHaveBeenCalled();
  });

  it('with the AI each channel gets its own version; one that could not be written keeps the words and is named', async () => {
    const { s, drafts, compose } = setup({ ai: true, adapt: { variants: [{ integrationId: 'bs', caption: 'For Bluesky' }, { integrationId: 'x', caption: '' }] } });
    expect(await s.reuse('org_a', 'u', 'ma', ask)).toMatchObject({ adapted: true, notWritten: ['X · x name'] });
    expect(compose.adapt).toHaveBeenCalledWith('org_a', { masterCaption: WORDS, mediaIds: [], channels: [{ integrationId: 'bs', regenerate: true }, { integrationId: 'x', regenerate: true }] });
    expect(drafts.create).toHaveBeenCalledWith('org_a', 'u', expect.objectContaining({ variants: [{ integrationId: 'bs', caption: 'For Bluesky' }, { integrationId: 'x', caption: WORDS }] }));
  });

  it('AR-8.3 a version that did not pass the checks is not used: the words stay and the channel is named', async () => {
    const { s, drafts } = setup({ ai: true, adapt: { variants: [{ integrationId: 'bs', caption: 'Now with 900 trees!', status: 'needs_attention' }, { integrationId: 'x', caption: 'For X', status: 'ready' }] } });
    expect(await s.reuse('org_a', 'u', 'ma', ask)).toMatchObject({ notWritten: ['BS · bs name'] });
    expect(drafts.create).toHaveBeenCalledWith('org_a', 'u', expect.objectContaining({ variants: [{ integrationId: 'bs', caption: WORDS }, { integrationId: 'x', caption: 'For X' }] }));
  });

  it('files of a post made here come along; those of any other post, or gone from the library, are named as left behind', async () => {
    const withFiles = (ids: string[]) => ({ posts: [post('1', WORDS, { files: true })], sent: [sent('ma', 'c1', { externalId: '1', variant: { composedPostId: 'c1', fields: { caption: WORDS, mediaIds: ids } } })] });
    const here = setup(withFiles(['m1']));
    expect(await here.s.reuse('org_a', 'u', 'ma', ask)).toMatchObject({ filesLeft: false });
    expect(here.drafts.create).toHaveBeenCalledWith('org_a', 'u', expect.objectContaining({ mediaIds: ['m1'] }));
    expect(await setup(withFiles(['m1', 'gone'])).s.reuse('org_a', 'u', 'ma', ask)).toMatchObject({ filesLeft: true });
    expect(await setup({ posts: [post('1', WORDS, { files: true })] }).s.reuse('org_a', 'u', 'ma', ask)).toMatchObject({ filesLeft: true });
  });

  it('AR-0.1 another workspace, a channel that is not offered, or a post that is gone is refused, and nothing is saved', async () => {
    const { s, drafts } = setup({ posts: [post('1'), post('2', ' '), post('3', 'x'.repeat(10_001))] });
    await expect(s.reuse('org_b', 'u', 'ma', ask)).rejects.toMatchObject({ status: 404 });
    await expect(s.reuse('org_a', 'u', 'ma', { ...ask, integrationIds: ['ma'] })).rejects.toMatchObject({ status: 400 });
    await expect(s.reuse('org_a', 'u', 'ma', { ...ask, integrationIds: ['theirs'] })).rejects.toMatchObject({ status: 400 });
    await expect(s.reuse('org_a', 'u', 'ma', { ...ask, postId: '9' })).rejects.toMatchObject({ status: 409 });
    await expect(s.reuse('org_a', 'u', 'ma', { ...ask, postId: '2' })).rejects.toMatchObject({ status: 400 });
    // never cut without a word
    await expect(s.reuse('org_a', 'u', 'ma', { ...ask, postId: '3' })).rejects.toMatchObject({ status: 400 });
    expect(drafts.create).not.toHaveBeenCalled();
  });
});
