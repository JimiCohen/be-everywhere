import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CLAIMABLE_STATES, TARGET_STATES } from './states';

const root = join(__dirname, '..', '..', '..', '..', '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/**
 * A post made in Schedule is also a row in the calendar, and only Schedule
 * sends it (D-080). Saved, moved or deleted through the calendar it looked
 * scheduled or moved, and never went out that way (D-175).
 */
describe('D-175 a post made in Schedule cannot be changed behind its back', () => {
  let PostsRepository: any;
  let PostsService: any;
  // Loaded by name: upstream files are outside the strict PostOnce type check
  beforeAll(async () => {
    const folder = '../../database/prisma/posts';
    ({ PostsRepository } = await import(/* @vite-ignore */ `${folder}/posts.repository`));
    ({ PostsService } = await import(/* @vite-ignore */ `${folder}/posts.service`));
  }, 120000);

  const build = (ofSchedule: number, channel = 'bluesky', state = 'DRAFT') => {
    const wrote: string[] = [];
    const count = vi.fn(async (..._: unknown[]) => ofSchedule);
    const write = (name: string) => async () => (wrote.push(name), { id: 'p1', posts: [] as unknown[] });
    const service = Object.assign(Object.create(PostsService.prototype), {
      // D-195: this workspace may use the calendar's composer
      _workspaceLimits: { mayUseOldComposer: () => undefined },
      _postRepository: {
        countOfSchedule: count,
        countPostsOfOtherOrganizations: async () => 0,
        getPostById: async () => ({ id: 'p1', state, integration: { providerIdentifier: channel } }),
        createOrUpdatePost: write('save'),
        changeState: write('state'),
        changeDate: write('date'),
        deletePost: write('delete'),
      },
      _automationService: { canAttach: async () => (wrote.push('automation'), true) },
      _integrationManager: { getSocialIntegration: (of: string) => (of === 'strict' ? { name: 'Strict', onlyInSchedule: true } : undefined) },
      _integrationService: { getIntegrationById: async (_org: string, id: string) => ({ providerIdentifier: id === 'ch1' ? channel : 'x' }) },
      startWorkflow: write('job'),
      stopPostJobs: write('stop job'),
    });
    return { service, wrote, count };
  };
  const body = (type: string) => ({
    type,
    date: '2027-01-16T09:00:00',
    tags: [],
    posts: [
      { integration: { id: 'ch0' }, group: 'g0', settings: { __type: 'x' }, value: [{ id: 'new', content: 'a' }] },
      { integration: { id: 'ch1' }, group: 'g1', automationId: 'a1', settings: { __type: 'bluesky' }, value: [{ id: 'p1', content: 'b' }] },
    ],
  });

  it('D-175: a cancelled post that is opened in the calendar and scheduled again is refused, not saved as if it would go out', async () => {
    for (const type of ['schedule', 'now', 'draft', 'update']) {
      const { service, wrote, count } = build(1);
      await expect(service.createPost('org1', body(type), 'WEB')).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/made in Schedule.*write it again/),
      });
      // every post of the request is checked before the first one is written
      expect(wrote).toEqual([]);
      expect(count).toHaveBeenCalledWith('org1', { ids: ['new', 'p1'], groups: ['g0', 'g1'] });
    }
  });

  it('D-206: a channel whose platform asks for a choice of audience takes no post here, whatever platform the request names', async () => {
    for (const type of ['schedule', 'now', 'draft', 'update']) {
      const { service, wrote } = build(0, 'strict');
      await expect(service.createPost('org1', body(type), 'WEB')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Strict posts are made in Schedule/) });
      expect(wrote).toEqual([]);
      // the composer and the chat tool ask this first, so the sentence is shown before anything is made
      await expect(service.validatePosts('org1', body(type).posts.slice(1))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Strict posts are made in Schedule/) });
    }
  });

  it('D-206: drafts made for every channel at once leave such a channel out and still reach the others', async () => {
    const { service } = build(0, 'strict');
    const drafted: string[] = [];
    Object.assign(service._integrationService, {
      getIntegrationsList: async () => [{ id: 'ch0', providerIdentifier: 'x' }, { id: 'ch1', providerIdentifier: 'strict' }],
    });
    service.createPost = async (_org: string, made: { posts: { integration: { id: string } }[] }) => drafted.push(made.posts[0].integration.id);
    await service.generatePostsDraft('org1', { week: 2, year: 2099, posts: [{ list: [{ post: 'a' }] }] });
    expect(drafted).toEqual(['ch0']);
    expect(read('libraries/nestjs-libraries/src/database/prisma/autopost/autopost.service.ts')).toMatch(/\.filter\(\(i\) => this\._postsService\.takesPostsHere\(i\.providerIdentifier\)\)/);
  });

  it('D-206: an old post of such a channel cannot be sent through its status or a new date, and can still become a draft', async () => {
    const refused = { status: 409, message: expect.stringMatching(/Strict posts are made in Schedule/) };
    const draft = build(0, 'strict');
    await expect(draft.service.changePostStatus('org1', 'p1', 'schedule')).rejects.toMatchObject(refused);
    expect(draft.wrote).toEqual([]);
    await draft.service.changePostStatus('org1', 'p1', 'draft');
    expect(draft.wrote).toContain('state');
    for (const state of ['PUBLISHED', 'ERROR', 'QUEUE']) {
      const { service, wrote } = build(0, 'strict', state);
      await expect(service.changeDate('org1', 'p1', '2027-01-16T09:00:00')).rejects.toMatchObject(refused);
      expect(wrote).toEqual([]);
    }
  });

  it('D-206: a clipping for such a channel is refused at the start, before it costs anything', async () => {
    const file = '../../database/prisma/clipping/clipping.service';
    const { ClippingService } = await import(/* @vite-ignore */ file);
    const start = ClippingService.prototype.startClipping.toString();
    expect(start).toMatch(/refuseChannelOfSchedule\(channel\.providerIdentifier\)[\s\S]*createClipping/);
  }, 60000);

  it('D-206: the composer does not choose such a channel by itself, and the assistant gets the sentence', () => {
    const modal = read('apps/frontend/src/components/new-launch/add.edit.modal.tsx');
    expect(modal.match(/integration && !integration\.onlyInSchedule/g)).toHaveLength(2);
    expect(read('libraries/nestjs-libraries/src/chat/tools/integration.schedule.post.ts')).toMatch(/validatePosts\([\s\S]*?catch \(err: any\)[\s\S]*?errors: err\?\.message/);
  });

  it('D-206: TikTok and YouTube are such platforms', async () => {
    const folder = '../../integrations/social';
    const { TiktokProvider } = await import(/* @vite-ignore */ `${folder}/tiktok.provider`);
    const { YoutubeProvider } = await import(/* @vite-ignore */ `${folder}/youtube.provider`);
    for (const Provider of [TiktokProvider, YoutubeProvider]) expect(new Provider().onlyInSchedule).toBe(true);
  }, 60000);

  it('D-175: moving it, or changing its status through the API, is refused too: it would still go out at its old time', async () => {
    const { service, wrote } = build(1);
    await expect(service.changeDate('org1', 'p1', '2027-01-16T09:00:00')).rejects.toMatchObject({ status: 409 });
    await expect(service.changePostStatus('org1', 'p1', 'schedule')).rejects.toMatchObject({ status: 409 });
    expect(wrote).toEqual([]);
  });

  it('D-175: a post made in the calendar is saved, moved and deleted as before', async () => {
    const { service, wrote } = build(0);
    await service.createPost('org1', body('schedule'), 'WEB');
    await service.changeDate('org1', 'p1', '2027-01-16T09:00:00');
    await service.changePostStatus('org1', 'p1', 'schedule');
    await service.deletePost('org1', 'g1');
    expect(wrote).toEqual(expect.arrayContaining(['save', 'date', 'state', 'delete']));
  });

  it('D-175: deleting is refused while Schedule still has work to do for it or for another channel of the group', async () => {
    const { service, wrote, count } = build(1);
    await expect(service.deletePost('org1', 'g1')).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/Cancel it in Schedule/),
    });
    expect(wrote).toEqual([]);
    const [, asked] = count.mock.calls[0] as [string, { groups: string[]; states: string[] }];
    expect(asked.groups).toEqual(['g1']);
    // one that is out, or that the owner closed, can be cleared from the calendar
    for (const state of ['published', 'verified', 'done_manually', 'skipped']) expect(asked.states).not.toContain(state);
    for (const state of [...CLAIMABLE_STATES, 'publishing', 'processing', 'failed', 'needs_attention']) expect(asked.states).toContain(state);
    for (const state of asked.states) expect(TARGET_STATES).toContain(state);
  });

  it('D-175: the question to the database is limited to the workspace', async () => {
    const count = vi.fn(async (..._: unknown[]) => 2);
    const repository = new PostsRepository({ model: { post: { count } } });
    expect(await repository.countOfSchedule('org1', { ids: ['p1'], groups: ['g1'] })).toBe(2);
    expect(count).toHaveBeenLastCalledWith({
      where: { organizationId: 'org1', OR: [{ id: { in: ['p1'] } }, { group: { in: ['g1'] } }], poTargets: { some: {} } },
    });
    await repository.countOfSchedule('org1', { groups: ['g1'], states: ['scheduled'] });
    expect(count).toHaveBeenLastCalledWith({
      where: { organizationId: 'org1', OR: [{ id: { in: [] } }, { group: { in: ['g1'] } }], poTargets: { some: { state: { in: ['scheduled'] } } } },
    });
  });

  it('D-175: the assistant gets the reason too, instead of a failed tool', () => {
    expect(read('libraries/nestjs-libraries/src/chat/tools/delete.post.tool.ts')).toMatch(/catch \(err: any\)[\s\S]*errors: err\?\.message/);
  });
});

describe('D-175 the calendar does not offer what the server refuses', () => {
  const calendar = read('apps/frontend/src/components/launches/calendar.tsx');

  it('D-175: a card of Schedule cannot be dragged, and a click opens Schedule', () => {
    expect(calendar).toContain('canDrag: !inSchedule');
    expect(calendar).toMatch(/onClick=\{inSchedule \? openSchedule : editPost\}/);
    expect(calendar).toContain("router.push('/postonce/schedule')");
  });

  it('D-175: a move or a delete the server refuses is said and undone on the screen', () => {
    const drop = calendar.slice(calendar.indexOf('fetch(`/posts/${item.id}/date`'), calendar.indexOf('collect: (monitor) => ({\n      canDrop'));
    expect(drop).toMatch(/if \(!response\.ok\)[\s\S]*toaster\.show[\s\S]*changeDate\(item\.id, fromUtc\(post\.publishDate\)\)[\s\S]*reloadCalendarView\(\);\s*return;/);
    const remove = calendar.slice(calendar.indexOf('fetch(`/posts/${post.group}`, {\n        method'), calendar.indexOf("t('post_deleted_successfully'"));
    expect(remove).toMatch(/if \(!response\.ok\)[\s\S]*toaster\.show[\s\S]*return;/);
  });
});
