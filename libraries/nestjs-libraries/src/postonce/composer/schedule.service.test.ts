import { describe, expect, it, vi } from 'vitest';
import { NumbersNotAllowed } from '../publishing/adapter';
import { ScheduleService } from './schedule.service';
import { ownerVoiceProfile, type VoiceProfileInput } from '../voice/voice-profile';

const voiceOf = (calls: { voice: VoiceProfileInput }) => calls.voice;
import { POST_IMAGE, POST_SETTINGS, type ScheduleChannel } from './schedule.plan';
import { approvalHash, approvedContentOf } from '../publishing/approval';

const channel: ScheduleChannel & { picture: null } = {
  id: 'bs',
  platform: 'bluesky',
  name: 'Bluesky account',
  picture: null,
  disabled: false,
  refreshNeeded: false,
  inBetweenSteps: false,
};
const body = (caption = 'Morning ride.') => ({
  localTime: '2099-01-01T09:00',
  timeZone: 'Europe/London',
  variants: [{ integrationId: 'bs', caption, confirmations: [], approvedHash: approvalHash(approvedContentOf({ content: caption, image: POST_IMAGE, settings: POST_SETTINGS })) }],
});

function service(createResult: unknown) {
  const calls = { channels: [] as string[], create: 0, voice: ownerVoiceProfile as VoiceProfileInput };
  const repo = {
    channels: async (org: string) => {
      calls.channels.push(org);
      return org === 'org_a' ? [channel] : [];
    },
    create: async () => {
      calls.create++;
      return createResult;
    },
  };
  const adapters = { get: (p: string) => (p === 'bluesky' ? {} : undefined), displayName: (p: string) => p };
    const voice = { get: async () => voiceOf(calls) };
  const handles = { forOrganization: async () => () => ({ handles: [], knownHandles: null }) };
  return { s: new ScheduleService(repo as never, adapters as never, voice as never, handles as never, {} as never, { dateProblem: () => null, postsProblem: async () => null } as never), calls };
}

describe('ScheduleService', () => {
  it('AR-2.3 the same text on the same channel at the same time is scheduled once, even if Schedule is pressed twice', async () => {
    const { s } = service(null);
    const r = await s.schedule('org_a', 'user_1', body());
    expect(r.created).toBeNull();
    expect(r.plan.ok).toBe(false);
    expect(r.plan.problems.join(' ')).toMatch(/already scheduled/);
  });

  it('AR-0.1 channels are looked up in the caller organization only, and nothing is written for another organization', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [] });
    const r = await s.schedule('org_b', 'user_1', body());
    expect(calls.channels).toEqual(['org_b']);
    expect(r.created).toBeNull();
    expect(calls.create).toBe(0);
  });

  it('nothing is written when a check fails', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [] });
    const r = await s.schedule('org_a', 'user_1', body('x'.repeat(301)));
    expect(r.created).toBeNull();
    expect(calls.create).toBe(0);
  });

  it('writes once when every check passes', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [{ id: 't', integrationId: 'bs' }] });
    const r = await s.schedule('org_a', 'user_1', body());
    expect(r.created).toEqual({ composedPostId: 'c', targets: [{ id: 't', integrationId: 'bs' }] });
    expect(calls.create).toBe(1);
  });

  it('AR-8.1 the checks use the workspace voice profile, not the seed', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [] });
    calls.voice = { ...ownerVoiceProfile, rules: { bannedChars: [], bannedPhrases: [{ phrase: 'ride' }] } };
    const r = await s.check('org_a', body('Morning ride.'));
    expect(r.ok).toBe(false);
    expect(r.variants[0].issues.some((i) => i.ruleId === 'AR-8.6')).toBe(true);
  });
});

describe('D-183 a platform with its own posting screen', () => {
  const FILE = 'https://files.example/uploads/2026/12/16/tiktok-version.mp4';
  const info = { kind: 'video', mime: 'video/mp4', bytes: 5_000_000, width: 1080, height: 1920, durationSec: 21, fps: 30, videoCodec: 'h264', audioCodec: 'aac' };
  const setup = () => {
    const asked: unknown[][] = [];
    const created: { variants: Record<string, unknown>[] }[] = [];
    const repo = {
      channels: async (org: string) => (org === 'org_a' ? [{ ...channel, id: 'tt', platform: 'tiktok', name: 'TikTok account' }] : []),
      create: async (_org: string, _user: string, _schedule: unknown, variants: Record<string, unknown>[]) => (created.push({ variants }), { composedPostId: 'c', targets: [] }),
    };
    const posting = {
      options: async (ref: unknown) => (asked.push(['options', ref]), { available: true, options: { nickname: 'Owner Nick' } }),
      check: async (...args: unknown[]) => (asked.push(['check', ...args]), { settings: { privacy_level: 'SELF_ONLY' }, issues: [] }),
    };
    const adapters = { get: () => ({ mediaFormats: ['video'], posting }), displayName: () => 'TikTok' };
    const media = {
      media: async (org: string, ids: string[]) => {
        asked.push(['media', org, ids]);
        return org === 'org_a' ? [{ id: 'm1', type: 'video', alt: null, renditions: [{ platform: 'tiktok', format: 'video', status: 'completed', probe: { info }, publicUrl: FILE }] }] : [];
      },
    };
    const voice = { get: async () => ownerVoiceProfile };
    const handles = { forOrganization: async () => () => ({ handles: [], knownHandles: null }) };
    return { s: new ScheduleService(repo as never, adapters as never, voice as never, handles as never, media as never, { dateProblem: () => null, postsProblem: async () => null } as never), asked, created };
  };
  const tiktok = (settings: Record<string, unknown>, approvedHash?: string) => ({
    ...body(),
    mediaIds: ['m1'],
    variants: [{ integrationId: 'tt', caption: 'Planting day', confirmations: [], settings, approvedHash }],
  });

  it('TT-7 the choices are checked with the platform on Check and again on Schedule, against the video that will post', async () => {
    const { s, asked, created } = setup();
    const choices = { privacy_level: 'SELF_ONLY', anything: 'else' };
    const plan = await s.check('org_a', tiktok(choices));
    const ref = { organizationId: 'org_a', integrationId: 'tt' };
    expect(asked).toEqual([
      ['media', 'org_a', ['m1']],
      ['check', ref, choices, [info]],
    ]);
    const r = await s.schedule('org_a', 'user_1', tiktok(choices, plan.variants[0].contentHash));
    expect(r.created).not.toBeNull();
    expect(asked.filter(([what]) => what === 'check')).toHaveLength(2);
    // what is stored is what the platform's check gave back, not what the browser sent
    expect(created[0].variants[0]).toMatchObject({ image: JSON.stringify([{ path: FILE }]), settings: JSON.stringify({ privacy_level: 'SELF_ONLY' }) });
  });

  it('AR-0.1 the posting screen opens only for a channel of the caller', async () => {
    const { s, asked } = setup();
    expect(await s.posting('org_a', 'tt')).toEqual({ available: true, options: { nickname: 'Owner Nick' } });
    await expect(s.posting('org_b', 'tt')).rejects.toThrow(/not one of your channels/);
    expect(asked).toHaveLength(1);
  });

  it('D-182 the screen learns from the publisher what a channel takes', async () => {
    const { s } = setup();
    expect((await s.channels('org_a'))[0]).toMatchObject({ mediaFormats: ['video'], posting: true });
    expect((await service(null).s.channels('org_a'))[0]).toMatchObject({ mediaFormats: [], posting: false });
  });
});

describe('D-163 the list says whether a waiting post is being tried again, and why', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'tgt_1',
    state: 'scheduled',
    dueAt: new Date('2027-01-15T09:00:00Z'),
    retryAt: null,
    attemptCount: 0,
    timeZone: 'Europe/London',
    localTime: '2027-01-15T09:00',
    permalink: null,
    verifiedAt: null,
    integration: { name: 'Shop', picture: null, providerIdentifier: 'bluesky' },
    variant: { fields: { caption: 'Hello' }, costEstimateUsd: 0 },
    attempts: [],
    externalId: null,
    _count: { attempts: 0 },
    ...over,
  });
  const listOf = async (rows: unknown[]) => {
    const adapters = { get: () => ({}), displayName: (p: string) => p };
    return new ScheduleService({ list: async () => rows } as never, adapters as never, {} as never, {} as never, {} as never).list('org_a');
  };
  const retryAt = new Date('2027-01-15T09:05:00Z');

  it('AR-2.9 a post waiting after an error that is retried by itself says "automatic"', async () => {
    const [item] = await listOf([row({ retryAt, attemptCount: 1, attempts: [{ reason: 'Bluesky had a problem on its side (error 503).', userHint: null }] })]);
    expect(item).toMatchObject({ retry: 'automatic', reason: 'Bluesky had a problem on its side (error 503).' });
  });

  it('AR-2.8 a post the owner sent back with Retry says "now", so the screen does not repeat the old reason as if it still held', async () => {
    const [item] = await listOf([row({ retryAt, attemptCount: 0, attempts: [{ reason: 'The connection to Bluesky needs to be renewed.', userHint: null }] })]);
    expect(item.retry).toBe('now');
  });

  it('AR-2.8 that holds after the automatic tries ran out too: the owner pressing Retry is not "by itself"', async () => {
    // Retry sets the try count back to zero; the last attempt on file is still the fifth automatic one
    const [item] = await listOf([row({ retryAt, attemptCount: 0, attempts: [{ reason: 'Bluesky asked Be Everywhere to slow down. Be Everywhere tried 5 times.', userHint: null }] })]);
    expect(item.retry).toBe('now');
  });

  it('AR-2.8 a post that waits for its first try, or is no longer waiting, is not being tried again', async () => {
    const items = await listOf([
      row({}),
      row({ state: 'preflight_passed' }),
      row({ state: 'failed', retryAt, attemptCount: 5, attempts: [{ reason: 'x', userHint: null }] }),
      row({ state: 'verified', retryAt, attemptCount: 1 }),
    ]);
    expect(items.map((i) => i.retry)).toEqual([null, null, null, null]);
  });

  it('AR-2.13 the list says when an earlier try may be live, so cancelling can warn', async () => {
    const items = await listOf([row({}), row({ _count: { attempts: 1 } }), row({ externalId: 'at://post' })]);
    expect(items.map((i) => i.mayBeLive)).toEqual([false, true, true]);
  });
});

describe('IG-9 the invitations of a post', () => {
  const target = { id: 't', postId: 'p', integrationId: 'ig', idempotencyKey: 'k', approvedContentHash: null, externalId: '1799', integration: { providerIdentifier: 'instagram' } };
  const make = (statuses: () => Promise<unknown>, row: unknown = target) => {
    const repo = { externalPost: async (org: string) => (org === 'org_a' ? row : null) };
    const adapters = { get: () => ({ collaborators: { names: () => [], statuses } }), displayName: () => 'Instagram' };
    return new ScheduleService(repo as never, adapters as never, {} as never, {} as never, {} as never, {} as never);
  };

  it('IG-9 AR-0.1 they are read for a post of the own workspace only', async () => {
    const answer = [{ name: 'grove.friends', status: 'waiting' }];
    expect(await make(async () => answer).collaborators('org_a', 't')).toEqual(answer);
    await expect(make(async () => answer).collaborators('org_b', 't')).rejects.toMatchObject({ status: 404 });
    await expect(make(async () => answer, { ...target, externalId: null }).collaborators('org_a', 't')).rejects.toMatchObject({ status: 404 });
  });

  it('IG-9 AR-8.5 when Instagram does not answer, the person is told so without the raw error', async () => {
    const s = make(async () => {
      throw new Error('secret detail');
    });
    await expect(s.collaborators('org_a', 't')).rejects.toMatchObject({ status: 502, message: 'Instagram did not say what became of the invitations. Try again in a minute.' });
  });
});

describe('D-209 the posts that are on an account', () => {
  const make = (recent?: () => Promise<unknown>, more = {}) => {
    const repo = { channels: async (org: string, ids: string[]) => (org === 'org_a' && ids[0] === 'c' ? [{ id: 'c', platform: 'threads' }] : []) };
    const adapters = { get: () => ({ recent, ...more }), displayName: () => 'Threads' };
    return new ScheduleService(repo as never, adapters as never, {} as never, {} as never, {} as never, {} as never);
  };

  it('AR-0.1 are read for a channel of the own workspace only, and only where the platform can list them', async () => {
    const posts = [{ id: '1', text: 'Words', picture: null, at: null, permalink: null }];
    expect(await make(async () => posts).ownPosts('org_a', 'c')).toEqual(posts);
    await expect(make(async () => posts).ownPosts('org_b', 'c')).rejects.toMatchObject({ status: 404 });
    await expect(make().ownPosts('org_a', 'c')).rejects.toMatchObject({ status: 404 });
  });

  it('D-209 the platform is asked once in 30 seconds for one channel, and again after a failure', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T10:00:00Z'), toFake: ['Date'] });
    try {
      const recent = vi.fn(async () => [{ id: '1', text: 'Words', picture: null, at: null, permalink: null }]);
      const service = make(recent);
      await Promise.all([service.ownPosts('org_a', 'c'), service.ownPosts('org_a', 'c')]);
      await service.ownPosts('org_a', 'c');
      expect(recent).toHaveBeenCalledTimes(1);
      // another workspace is still refused while the answer is kept
      await expect(service.ownPosts('org_b', 'c')).rejects.toMatchObject({ status: 404 });
      vi.setSystemTime(new Date('2026-12-30T10:00:30Z'));
      recent.mockRejectedValueOnce(new Error('away'));
      await expect(service.ownPosts('org_a', 'c')).rejects.toMatchObject({ status: 502 });
      expect(await service.ownPosts('org_a', 'c')).toHaveLength(1);
      expect(recent).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('D-233 where all accounts share one quota, the platform says how long an answer is kept, and the answer says when it was read', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T10:00:00Z'), toFake: ['Date'] });
    try {
      const posts = vi.fn(async () => [{ id: '1', rank: null }, { id: '2', rank: 3 }]);
      const service = make(undefined, { best: { by: 'views', posts }, keepPostsMs: 600_000 });
      await service.bestPosts('org_a', 'c');
      vi.setSystemTime(new Date('2026-12-30T10:09:59Z'));
      expect(await service.bestPosts('org_a', 'c')).toMatchObject({ readAt: '2026-12-30T10:00:00.000Z', posts: [{ id: '2' }, { id: '1' }] });
      expect(posts).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date('2026-12-30T10:10:00Z'));
      await service.bestPosts('org_a', 'c');
      expect(posts).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('D-233 a connection that may post but not read numbers is not called broken', async () => {
    const service = make(undefined, { best: { by: '', posts: async () => Promise.reject(new NumbersNotAllowed('secret detail')) } });
    await expect(service.bestPosts('org_a', 'c')).rejects.toMatchObject({ status: 502, message: 'This connection to Threads may post, but not read numbers. Reconnect your Threads account to see them here.' });
  });

  it('AR-3.4 AR-8.5 a refused sign-in asks for a reconnect, anything else to try again, without the raw error', async () => {
    const fails = (e: Error) => make(async () => Promise.reject(e)).ownPosts('org_a', 'c');
    await expect(fails(Object.assign(new Error('secret detail'), { type: 'refresh_token' }))).rejects.toMatchObject({ status: 502, message: 'The connection to Threads needs to be renewed. Reconnect your Threads account, then try again.' });
    await expect(fails(new Error('secret detail'))).rejects.toMatchObject({ status: 502, message: 'Threads did not give the posts of this account. Try again in a minute.' });
  });
});

describe('D-226 a post that still waits can be changed', () => {
  const setup = (result: string, row: unknown = null, files: unknown[] = []) => {
    const changes: { id: string; variant: Record<string, unknown> }[] = [];
    const repo = {
      channels: async (org: string) => (org === 'org_a' ? [channel, { ...channel, id: 'b2' }] : []),
      change: async (_org: string, _user: string, id: string, _when: unknown, variant: Record<string, unknown>) => (changes.push({ id, variant }), result),
      changeable: async () => row,
    };
    const adapters = { get: (p: string) => (p === 'bluesky' ? {} : undefined), displayName: (p: string) => p };
    const limits = { dateProblem: () => null, postsProblem: async () => 'The cap of the day must not be asked for a change.' };
    const s = new ScheduleService(repo as never, adapters as never, { get: async () => ownerVoiceProfile } as never, { forOrganization: async () => () => ({ handles: [], knownHandles: null }) } as never, { files: async () => files } as never, limits as never);
    return { s, changes };
  };

  it('D-226 it goes through the checks and the approval of a new post, and the cap of the day does not count it again', async () => {
    const { s, changes } = setup('changed');
    await expect(s.change('org_a', 'u', 't1', body())).resolves.toMatchObject({ changed: true });
    expect(changes).toHaveLength(1);
    expect((await s.change('org_a', 'u', 't1', body('x'.repeat(301)))).changed).toBe(false);
    const unapproved = body();
    unapproved.variants[0].approvedHash = 'a'.repeat(64);
    expect((await s.change('org_a', 'u', 't1', unapproved)).plan.variants[0].issues.some((i) => i.ruleId === 'AR-5.3')).toBe(true);
    expect((await s.change('org_a', 'u', 't1', { ...body(), localTime: '2020-01-01T09:00' })).changed).toBe(false);
    expect((await s.change('org_b', 'u', 't1', body())).changed).toBe(false);
    expect(changes).toHaveLength(1);
  });

  it('D-226 one change is for one post', async () => {
    const { s, changes } = setup('changed');
    const two = body();
    two.variants.push({ ...two.variants[0], integrationId: 'b2' });
    expect(await s.change('org_a', 'u', 't1', two)).toMatchObject({ changed: false, plan: { ok: false } });
    expect(changes).toEqual([]);
  });

  it('AR-2.3 a post that began to go out is refused, and so is a change into a post that is already there', async () => {
    await expect(setup('gone').s.change('org_a', 'u', 't1', body())).rejects.toMatchObject({ status: 409 });
    await expect(setup('gone').s.content('org_a', 't1')).rejects.toMatchObject({ status: 409 });
    const twin = await setup('twin').s.change('org_a', 'u', 't1', body());
    expect(twin).toMatchObject({ changed: false, plan: { ok: false } });
    expect(twin.plan.problems.join(' ')).toMatch(/already scheduled/);
  });

  it('D-226 opening it says when a file or a choice is not on file any more', async () => {
    const row = (fields: object, post: object = {}) => ({ integrationId: 'bs', timeZone: 'UTC', localTime: '2099-01-01T09:00', variant: { fields, locked: false }, post: { content: 'Hi', image: '[]', settings: '{}', ...post } });
    const open = (r: unknown, files: unknown[] = []) => setup('changed', r, files).s.content('org_a', 't1');
    expect(await open(row({ caption: 'Hi', mediaIds: ['f'], choices: { a: 1 } }), [{ id: 'f', path: '/f.png' }])).toMatchObject({ caption: 'Hi', settings: { a: 1 }, media: [{ id: 'f' }], incomplete: false });
    expect((await open(row({ caption: 'Hi', mediaIds: ['f'], choices: null }))).incomplete).toBe(true);
    // a post from before D-226
    expect((await open(row({ caption: 'Hi' }))).incomplete).toBe(false);
    expect((await open(row({ caption: 'Hi' }, { image: '[{"path":"/v.mp4"}]' }))).incomplete).toBe(true);
    expect((await open(row({ caption: 'Hi' }, { settings: '{"post_type":"post"}' }))).incomplete).toBe(true);
  });

  it('D-226 a draft that was scheduled before is not scheduled again', async () => {
    const { s } = service('draft_gone');
    await expect(s.schedule('org_a', 'user_1', { ...body(), draftId: 'd1' })).rejects.toMatchObject({ status: 409, message: 'This draft was changed, scheduled or deleted somewhere else meanwhile.' });
  });
});
