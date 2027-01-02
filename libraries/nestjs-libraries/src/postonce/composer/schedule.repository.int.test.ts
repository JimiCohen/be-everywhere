import { createHash, randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PublishingRepository } from '../publishing/publishing.repository';
import { scheduleFor } from '../publishing/wall-clock';
import { DraftRepository, type DraftInput } from './draft.repository';
import type { PlannedVariant } from './schedule.plan';
import { ScheduleRepository } from './schedule.repository';

/** Against a throwaway Postgres, as publishing.repository.int.test.ts: skipped without POSTONCE_TEST_DATABASE_URL. */
const url = process.env.POSTONCE_TEST_DATABASE_URL;

describe.skipIf(!url)('D-226 changing a post and scheduling a draft, in Postgres', () => {
  let prisma: PrismaClient;
  let schedules: ScheduleRepository;
  let publishing: PublishingRepository;
  let drafts: DraftRepository;
  let org: string;
  let channel: string;

  const at = (localTime = '2027-01-15T09:00') => scheduleFor(localTime, 'UTC');
  const version = (caption: string): PlannedVariant => ({
    integrationId: channel, platform: 'bluesky', channelName: 'c', format: 'text', profileVersion: 1, caption, media: [], image: '[]', settings: '{}', mediaIds: [], choices: null,
    locked: false, issues: [], changes: [], confirmed: [], unconfirmed: [], costUsd: 0, contentHash: createHash('sha256').update(caption).digest('hex'), ok: true,
  });
  const add = async (caption: string, when = at()) => {
    const made = await schedules.create(org, 'u', when, [version(caption)]);
    if (!made || made === 'draft_gone') throw new Error('not created');
    return made.targets[0].id;
  };
  const target = (id: string) => prisma.publishTarget.findUniqueOrThrow({ where: { id }, include: { post: true, variant: true, transitions: { orderBy: { createdAt: 'asc' } } } });
  const claim = (id: string, now: Date) => publishing.claim(id, randomUUID(), now, new Date(now.getTime() + 60_000), 'test');

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    schedules = new ScheduleRepository(holder, holder, holder);
    publishing = new PublishingRepository(holder, holder, holder, holder, holder);
    drafts = new DraftRepository(holder, holder);
    org = (await prisma.organization.create({ data: { name: `change-${randomUUID()}` } })).id;
    channel = (await prisma.integration.create({ data: { organizationId: org, internalId: randomUUID(), name: 'C', providerIdentifier: 'bluesky', type: 'social', token: 'not-a-real-token' } })).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    const where = { organizationId: org };
    await prisma.targetTransition.deleteMany({ where });
    await prisma.publishAttempt.deleteMany({ where });
    await prisma.publishTarget.deleteMany({ where });
    await prisma.postVariant.deleteMany({ where });
    await prisma.composedPost.deleteMany({ where });
    await prisma.post.deleteMany({ where });
    await prisma.integration.deleteMany({ where });
    await prisma.organization.delete({ where: { id: org } });
    await prisma.$disconnect();
  });

  it('D-226 the same rows hold the new text and time, and the checks before the post run again', async () => {
    const id = await add('first');
    await prisma.publishTarget.update({ where: { id }, data: { state: 'preflight_passed', preflightDayAt: new Date(), preflightFinalAt: new Date() } });
    const before = await prisma.publishTarget.count({ where: { organizationId: org } });
    expect(await schedules.change(org, 'u', id, at('2027-01-16T10:00'), version('second'))).toBe('changed');
    const t = await target(id);
    expect(t).toMatchObject({ state: 'scheduled', localTime: '2027-01-16T10:00', preflightDayAt: null, preflightFinalAt: null, approvedContentHash: version('second').contentHash });
    expect(t.post).toMatchObject({ content: 'second', publishDate: t.dueAt, state: 'DRAFT' });
    expect(t.variant.fields).toMatchObject({ caption: 'second' });
    expect(t.transitions.at(-1)).toMatchObject({ fromState: 'preflight_passed', toState: 'scheduled', actor: 'user:u' });
    expect(await prisma.publishTarget.count({ where: { organizationId: org } })).toBe(before);
    // the old time and text are free again
    expect(await add('first')).toBeTruthy();
  });

  it('AR-2.3 a post that is going out, was tried, was cancelled or belongs to another workspace is not changed', async () => {
    const id = await add('claimed');
    const due = at().dueAt;
    expect(await schedules.change('other', 'u', id, at(), version('x'))).toBe('gone');
    expect(await claim(id, due)).not.toBeNull();
    expect(await schedules.change(org, 'u', id, at(), version('x'))).toBe('gone');
    expect(await schedules.changeable(org, id)).toBeNull();
    // back in the queue after a try: it still counts as tried, also after the owner's retry sets the count to zero
    await prisma.publishTarget.update({ where: { id }, data: { state: 'scheduled', claimedBy: null, attemptCount: 0 } });
    expect(await schedules.change(org, 'u', id, at(), version('x'))).toBe('gone');
    expect((await target(id)).post.content).toBe('claimed');
    const other = await add('cancelled');
    await publishing.transition({ targetId: other, from: 'scheduled', to: 'skipped', actor: 'u' });
    expect(await schedules.change(org, 'u', other, at(), version('x'))).toBe('gone');
  });

  it('AR-2.3 a change and the claim of the worker at the same moment: one wins, and what is sent is what was approved', async () => {
    const wins = { change: 0, claim: 0 };
    for (let n = 0; n < 30; n++) {
      const id = await add(`race ${n}`);
      const due = at().dueAt;
      const [changed, claimed] = await Promise.all([schedules.change(org, 'u', id, at(), version(`new ${n}`)), claim(id, due)]);
      const t = await target(id);
      expect(t.post.content).toBe(changed === 'changed' ? `new ${n}` : `race ${n}`);
      expect(t.approvedContentHash).toBe(version(t.post.content).contentHash);
      // claimed before the change could be written means not changed; claimed after it carries the new approval
      if (claimed) expect(claimed.target.approvedContentHash).toBe(t.approvedContentHash);
      wins[changed === 'changed' ? 'change' : 'claim']++;
    }
    expect(wins.change + wins.claim).toBe(30);
  });

  it('AR-2.3 a change into a post that is already there is refused and changes nothing', async () => {
    await add('twin', at('2027-02-01T09:00'));
    const id = await add('not yet a twin', at('2027-02-01T09:00'));
    expect(await schedules.change(org, 'u', id, at('2027-02-01T09:00'), version('twin'))).toBe('twin');
    expect((await target(id)).post.content).toBe('not yet a twin');
    const two = await Promise.all([add('a', at('2027-02-02T09:00')), add('b', at('2027-02-02T09:00'))]);
    const race = await Promise.all(two.map((t) => schedules.change(org, 'u', t, at('2027-02-03T09:00'), version('same'))));
    expect(race.sort()).toEqual(['changed', 'twin']);
  });

  const draft = (caption: string): DraftInput => ({ localTime: '2027-01-15T09:00', timeZone: 'UTC', masterCaption: caption, mediaIds: ['f'], variants: [{ integrationId: channel, caption, settings: { a: 1 } }] });

  it('D-228 AR-0.1 what was sent or waits is listed for its workspace only, without what was cancelled or failed', async () => {
    const [out, off, failed] = [await add('went out'), await add('called off'), await add('went wrong')];
    await prisma.publishTarget.update({ where: { id: out }, data: { state: 'verified', externalId: 'at://1', permalink: 'https://b.example/1' } });
    await prisma.publishTarget.update({ where: { id: off }, data: { state: 'skipped' } });
    await prisma.publishTarget.update({ where: { id: failed }, data: { state: 'failed' } });
    const rows = await schedules.sent(org, 500);
    const words = rows.map((r) => (r.variant.fields as { caption: string }).caption);
    expect(rows.find((r) => r.externalId === 'at://1')).toMatchObject({ integrationId: channel, state: 'verified', permalink: 'https://b.example/1', variant: { fields: { caption: 'went out', mediaIds: expect.any(Array) } } });
    expect(words).not.toContain('called off');
    expect(words).not.toContain('went wrong');
    expect(await schedules.sent('other', 500)).toEqual([]);
  });

  it('D-226 a draft has nothing that can be sent, can be written again, and is seen by its workspace only', async () => {
    const targets = await prisma.publishTarget.count({ where: { organizationId: org } });
    const [id] = await drafts.create(org, 'u', [draft('one')]);
    expect(await prisma.publishTarget.count({ where: { organizationId: org } })).toBe(targets);
    expect(await drafts.update('other', id, draft('x'))).toBe(false);
    expect(await drafts.remove('other', id)).toBe(false);
    expect(await drafts.list('other')).toEqual([]);
    expect(await drafts.update(org, id, draft('two'))).toBe(true);
    expect(await drafts.list(org)).toMatchObject([{ id, masterCaption: 'two', brief: { mediaIds: ['f'] }, variants: [{ fields: { caption: 'two', choices: { a: 1 } } }] }]);
    expect(await drafts.remove(org, id)).toBe(true);
    expect(await drafts.count(org)).toBe(0);
  });

  it('D-226 a draft that was saved again is neither written over nor scheduled away by somebody who read the old one', async () => {
    const when = at('2027-03-02T09:00');
    const [id] = await drafts.create(org, 'u', [draft('read by A')]);
    const seen = (await drafts.list(org)).find((d) => d.id === id)!.updatedAt;
    await new Promise((done) => setTimeout(done, 5));
    expect(await drafts.update(org, id, draft('written by B'), seen)).toBe(true);
    expect(await drafts.update(org, id, draft('late A'), seen)).toBe(false);
    expect(await schedules.create(org, 'u', when, [version('read by A')], undefined, id, seen)).toBe('draft_gone');
    const now = (await drafts.list(org)).find((d) => d.id === id)!;
    expect(now).toMatchObject({ masterCaption: 'written by B', variants: [{ fields: { caption: 'written by B' } }] });
    expect(await schedules.create(org, 'u', when, [version('written by B')], undefined, id, now.updatedAt)).toMatchObject({ targets: [{}] });
  });

  it('AR-2.3 one draft is scheduled once, also by two requests at the same moment, and stays when its post is a twin', async () => {
    const [id] = await drafts.create(org, 'u', [draft('once')]);
    const when = at('2027-03-01T09:00');
    // other text in each request, so only the draft itself can stop the second one
    const made = await Promise.all([schedules.create(org, 'u', when, [version('once')], undefined, id), schedules.create(org, 'u', when, [version('once more')], undefined, id)]);
    expect(made.filter((m) => m === 'draft_gone')).toHaveLength(1);
    expect(await drafts.count(org)).toBe(0);
    const [again] = await drafts.create(org, 'u', [draft('twin')]);
    await add('twin of draft', when);
    expect(await schedules.create(org, 'u', when, [version('twin of draft')], undefined, again)).toBeNull();
    expect(await drafts.count(org)).toBe(1);
    // the draft of another workspace is neither found nor removed
    expect(await schedules.create('other', 'u', when, [version('z')], undefined, again).catch(() => 'refused')).toBe('draft_gone');
    expect(await drafts.count(org)).toBe(1);
  });
});
