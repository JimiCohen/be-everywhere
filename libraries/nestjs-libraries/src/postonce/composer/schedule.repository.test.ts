import { describe, expect, it } from 'vitest';
import { ScheduleRepository, scheduleKey } from './schedule.repository';
import { PublishingRepository } from '../publishing/publishing.repository';
import type { PlannedVariant } from './schedule.plan';
import type { Schedule } from '../publishing/wall-clock';
import { variantProblem } from '../publishing/preflight';

const schedule = { dueAt: new Date('2027-01-15T09:00:00Z'), timeZone: 'UTC', localTime: '2027-01-15T09:00', adjusted: null } as unknown as Schedule;
const variant = (integrationId: string, contentHash = 'a'.repeat(64)) =>
  ({ integrationId, caption: 'Hello', contentHash, format: 'post', profileVersion: 1, locked: false, issues: [], changes: [], confirmed: [], costUsd: 0 }) as unknown as PlannedVariant;

/**
 * A transaction double where the double-post read never sees the other request's rows, as
 * when two Schedule requests read before either writes, and where Postgres's unique index on
 * `scheduleKey` is the only thing left between them.
 */
const racingDb = () => {
  const groups: string[] = [];
  const keys = new Set<string>();
  const targets: { scheduleKey: string | null }[] = [];
  const stored: { validation: never }[] = [];
  const posts: { group: string; image: string; settings: string }[] = [];
  let n = 0;
  const id = () => ({ id: `row${++n}` });
  const tx = {
    publishTarget: {
      findFirst: async () => null,
      create: async ({ data }: { data: { scheduleKey: string | null } }) => {
        if (data.scheduleKey && keys.has(data.scheduleKey)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['scheduleKey'] } });
        if (data.scheduleKey) keys.add(data.scheduleKey);
        targets.push(data);
        return id();
      },
    },
    composedPost: { create: async () => id() },
    postVariant: {
      create: async ({ data }: { data: { validation: never } }) => {
        stored.push(data);
        return id();
      },
    },
    post: { create: async ({ data }: { data: (typeof posts)[number] }) => (groups.push(data.group), posts.push(data), id()) },
    targetTransition: { create: async () => id() },
  };
  const holder = { model: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } } as never;
  return { repo: new ScheduleRepository(holder, holder, holder), targets, stored, groups, posts };
};

describe('D-182 the post row carries what was approved', () => {
  it('AR-5.3 the file and the platform choices are written as the plan hashed them', async () => {
    const { repo, posts } = racingDb();
    const image = JSON.stringify([{ path: 'https://files.example/v.mp4' }]);
    const settings = JSON.stringify({ privacy_level: 'SELF_ONLY' });
    await repo.create('org', 'user', schedule, [{ ...variant('i1'), image, settings } as PlannedVariant]);
    expect(posts[0]).toMatchObject({ image, settings });
  });
});

describe('AR-2.11 what Schedule stores is what the pre-publish check reads (D-160)', () => {
  const check = (validation: never) =>
    variantProblem('Bluesky', { enabled: true, variantProfileVersion: 1, currentProfileVersion: 1, validation });

  it('AR-2.11 a scheduled version with no issue, or with warnings only, raises no pre-publish alarm', async () => {
    const { repo, stored } = racingDb();
    await repo.create('org', 'user', schedule, [variant('i1')]);
    const warned = { ...variant('i2'), issues: [{ ruleId: 'BSKY-2', severity: 'warn', message: 'Long for Bluesky.' }] } as unknown as PlannedVariant;
    await repo.create('org', 'user', schedule, [warned]);
    expect(stored).toHaveLength(2);
    for (const row of stored) expect(check(row.validation)).toBeNull();
  });

  it('AR-2.11 a blocking issue is stored as not ok, and the check reports its words', async () => {
    const { repo, stored } = racingDb();
    const blocked = { ...variant('i1'), issues: [{ ruleId: 'X-1', severity: 'block', message: 'Too long.' }] } as unknown as PlannedVariant;
    await repo.create('org', 'user', schedule, [blocked]);
    expect((stored[0].validation as { ok: boolean }).ok).toBe(false);
    expect(check(stored[0].validation)?.reason).toMatch(/Too long/);
  });
});

describe('D-175 every channel stands on its own in the calendar', () => {
  it('D-175 each channel has a group of its own: the calendar opens, copies and deletes by group', async () => {
    const { repo, groups } = racingDb();
    await repo.create('org', 'user', schedule, [variant('i1'), variant('i2'), variant('i3')]);
    expect(new Set(groups).size).toBe(3);
  });

  it('D-175 every waiting post is in the list, however many there are, with the latest 100 of the others', async () => {
    const at = (minutes: number) => new Date(Date.UTC(2027, 0, 1, 0, minutes));
    const rows = [
      ...Array.from({ length: 130 }, (_, i) => ({ id: `w${i}`, state: 'scheduled', dueAt: at(1000 + i) })),
      ...Array.from({ length: 120 }, (_, i) => ({ id: `d${i}`, state: 'verified', dueAt: at(i) })),
    ];
    const findMany = async ({ where, take, orderBy }: { where: { state: { in?: string[]; notIn?: string[] } }; take?: number; orderBy: unknown }) => {
      expect(orderBy).toEqual({ dueAt: 'desc' });
      return rows
        .filter((r) => (where.state.in ? where.state.in.includes(r.state) : !where.state.notIn?.includes(r.state)))
        .sort((a, b) => b.dueAt.getTime() - a.dueAt.getTime())
        .slice(0, take ?? rows.length);
    };
    const holder = { model: { publishTarget: { findMany } } } as never;
    const list = (await new ScheduleRepository(holder, holder, holder).list('org')) as unknown as { id: string; dueAt: Date }[];
    expect(list.filter((r) => r.id.startsWith('w'))).toHaveLength(130);
    expect(list.filter((r) => r.id.startsWith('d')).map((r) => r.id)).toEqual(Array.from({ length: 100 }, (_, i) => `d${119 - i}`));
    // newest due first, as before
    expect(list.map((r) => r.dueAt.getTime())).toEqual(list.map((r) => r.dueAt.getTime()).sort((a, b) => b - a));
  });
});

describe('AR-2.3 one post per channel, time and text, even when two Schedule requests race', () => {
  it('AR-2.3 the second of two racing requests gets null and writes no second target', async () => {
    const { repo, targets } = racingDb();
    const [a, b] = await Promise.all([
      repo.create('org', 'user', schedule, [variant('i1')]),
      repo.create('org', 'user', schedule, [variant('i1')]),
    ]);
    expect([a, b].filter((r) => r === null)).toHaveLength(1);
    expect(targets).toHaveLength(1);
  });

  it('AR-2.3 the same text on another channel, or other text on the same channel, is not a twin', async () => {
    const { repo, targets } = racingDb();
    expect(await repo.create('org', 'user', schedule, [variant('i1')])).not.toBeNull();
    expect(await repo.create('org', 'user', schedule, [variant('i2')])).not.toBeNull();
    expect(await repo.create('org', 'user', schedule, [variant('i1', 'b'.repeat(64))])).not.toBeNull();
    expect(await repo.create('org', 'user', { ...schedule, dueAt: new Date('2027-01-15T10:00:00Z') }, [variant('i1')])).not.toBeNull();
    expect(targets).toHaveLength(4);
  });

  it('AR-2.3 the key is stored on the target and depends on channel, instant and text only', () => {
    const k = scheduleKey('i1', schedule.dueAt, 'a'.repeat(64));
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(scheduleKey('i1', new Date(schedule.dueAt.getTime()), 'a'.repeat(64))).toBe(k);
    expect(scheduleKey('i2', schedule.dueAt, 'a'.repeat(64))).not.toBe(k);
  });

  it('AR-2.3 a unique conflict on any other key is a real failure, not a twin', async () => {
    const conflict = Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['idempotencyKey'] } });
    const holder = { model: { $transaction: async () => { throw conflict; } } } as never;
    await expect(new ScheduleRepository(holder, holder, holder).create('org', 'user', schedule, [variant('i1')])).rejects.toBe(conflict);
  });

  it('AR-2.3 any other database error still fails the request', async () => {
    const holder = { model: { $transaction: async () => { throw new Error('connection lost'); } } } as never;
    await expect(new ScheduleRepository(holder, holder, holder).create('org', 'user', schedule, [variant('i1')])).rejects.toThrow('connection lost');
  });
});

describe('AR-2.3 a skipped or moved target frees its schedule key', () => {
  const transitionData = async (to: string, patch?: { dueAt: Date }) => {
    let data: Record<string, unknown> = {};
    const tx = {
      publishTarget: {
        updateMany: async (q: { data: Record<string, unknown> }) => ((data = q.data), { count: 1 }),
        findUniqueOrThrow: async () => ({ organizationId: 'org' }),
      },
      targetTransition: { create: async () => ({}) },
    };
    const holder = { model: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } } as never;
    await new PublishingRepository(holder, holder, holder, holder, holder).transition({ targetId: 't', from: 'scheduled', to: to as never, actor: 'x', patch });
    return data;
  };

  it('AR-2.3 skipping clears the key, so the same post can be scheduled again', async () => {
    expect(await transitionData('skipped')).toMatchObject({ scheduleKey: null });
  });

  it('AR-2.3 moving the due time clears the key, which was for the old time', async () => {
    expect(await transitionData('scheduled', { dueAt: new Date() })).toMatchObject({ scheduleKey: null });
  });

  it('AR-2.3 any other change keeps the key', async () => {
    expect(await transitionData('publishing')).not.toHaveProperty('scheduleKey');
  });
});

describe('D-200 the post a question about its invitations is for', () => {
  it('AR-0.1 it is looked up by its ID and the workspace together', async () => {
    const asked: { where: object }[] = [];
    const target = { model: { publishTarget: { findFirst: async (q: { where: object }) => (asked.push(q), null) } } };
    const repo = Object.assign(Object.create(ScheduleRepository.prototype), { _target: target }) as ScheduleRepository;
    expect(await repo.externalPost('org_a', 't1')).toBeNull();
    expect(asked[0].where).toMatchObject({ id: 't1', organizationId: 'org_a' });
  });
});
