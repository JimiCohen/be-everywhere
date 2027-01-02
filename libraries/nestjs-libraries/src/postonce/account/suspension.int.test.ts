import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PublishingRepository } from '../publishing/publishing.repository';
import { SuspensionRepository } from './suspension.repository';
import { SuspensionService } from './suspension.service';
import { WorkspaceLimitsRepository } from './workspace-limits.repository';
import { WorkspaceLimitsService } from './workspace-limits.service';
import { WORKSPACE_LIMITS } from './workspace-limits';
import { HELD_REASON } from './suspension';

/**
 * Suspension and the caps against a real Postgres (D-194, D-193). Set POSTONCE_TEST_DATABASE_URL to a
 * throwaway database that already has the schema (never DATABASE_URL). Skipped when it is not set.
 */
const url = process.env.POSTONCE_TEST_DATABASE_URL;
const now = new Date('2027-01-15T09:00:00Z');
const lease = new Date('2027-01-15T09:10:00Z');

describe.skipIf(!url)('D-194 a suspended workspace in Postgres', () => {
  let prisma: PrismaClient;
  let publishing: PublishingRepository;
  let suspension: SuspensionService;
  const made: string[] = [];

  const workspace = async () => {
    const org = await prisma.organization.create({ data: { name: `suspend-${randomUUID()}` } });
    made.push(org.id);
    const channel = await prisma.integration.create({
      data: { organizationId: org.id, internalId: randomUUID(), name: 'Channel', providerIdentifier: 'mastodon', type: 'social', token: 'not-a-real-token' },
    });
    const composed = await prisma.composedPost.create({ data: { organizationId: org.id, masterCaption: 'made up', timeZone: 'UTC', localTime: '2027-01-15T09:00' } });
    const variant = await prisma.postVariant.create({ data: { organizationId: org.id, composedPostId: composed.id, integrationId: channel.id, format: 'post', fields: {}, profileVersion: 1 } });
    const target = async (state: 'scheduled' | 'preflight_passed' = 'scheduled') => {
      const post = await prisma.post.create({ data: { organizationId: org.id, integrationId: channel.id, content: 'made up', group: randomUUID(), publishDate: now, state: 'DRAFT' } });
      const row = await prisma.publishTarget.create({
        data: { organizationId: org.id, variantId: variant.id, postId: post.id, integrationId: channel.id, idempotencyKey: randomUUID(), state, dueAt: new Date('2027-01-15T08:59:00Z') },
      });
      return row.id;
    };
    const queued = () => prisma.post.create({ data: { organizationId: org.id, integrationId: channel.id, content: 'calendar', group: randomUUID(), publishDate: now, state: 'QUEUE' } });
    return { id: org.id, channelId: channel.id, target, queued };
  };
  const state = async (id: string) => (await prisma.publishTarget.findUniqueOrThrow({ where: { id }, select: { state: true } })).state;
  const dispatchable = async () => (await publishing.listDispatchable(now, 1000)).map((t) => t.id);

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    publishing = new PublishingRepository(holder, holder, holder, holder, holder);
    suspension = new SuspensionService(new SuspensionRepository(holder, holder, holder, holder));
  });

  afterAll(async () => {
    if (!prisma) return;
    for (const organizationId of made) {
      const where = { organizationId };
      await prisma.postOnceAlert.deleteMany({ where });
      await prisma.targetTransition.deleteMany({ where });
      await prisma.publishAttempt.deleteMany({ where });
      await prisma.publishTarget.deleteMany({ where });
      await prisma.postVariant.deleteMany({ where });
      await prisma.composedPost.deleteMany({ where });
      await prisma.post.deleteMany({ where });
      await prisma.integration.deleteMany({ where });
      await prisma.organization.delete({ where: { id: organizationId } });
    }
    await prisma.$disconnect();
  });

  it('D-194 its due post is not found and cannot be claimed, while another workspace’s is', async () => {
    const bad = await workspace();
    const good = await workspace();
    const [held, sent] = [await bad.target(), await good.target()];
    expect(await dispatchable()).toEqual(expect.arrayContaining([held, sent]));
    await prisma.organization.update({ where: { id: bad.id }, data: { suspendedAt: now, suspendedReason: 'test' } });
    const due = await dispatchable();
    expect(due).toContain(sent);
    expect(due).not.toContain(held);
    // a job that already knows the ID gets nothing either
    expect(await publishing.claim(held, 'claim-1', now, lease, 'worker:test')).toBeNull();
    expect(await state(held)).toBe('scheduled');
    expect(await publishing.claim(sent, 'claim-2', now, lease, 'worker:test')).not.toBeNull();
  });

  it('D-194 a post claimed a moment before the suspension stops at the last step before the platform', async () => {
    const bad = await workspace();
    const id = await bad.target();
    const claimed = await publishing.claim(id, 'claim-3', now, lease, 'worker:test');
    expect(claimed).not.toBeNull();
    await prisma.organization.update({ where: { id: bad.id }, data: { suspendedAt: now } });
    expect(await publishing.markCallStarted(id, 'claim-3', claimed!.attemptId, now)).toBe(false);
    expect((await prisma.publishTarget.findUniqueOrThrow({ where: { id } })).callStartedAt).toBeNull();
    // the same step passes for a workspace that is not suspended
    const good = await workspace();
    const other = await good.target();
    const won = await publishing.claim(other, 'claim-4', now, lease, 'worker:test');
    expect(await publishing.markCallStarted(other, 'claim-4', won!.attemptId, now)).toBe(true);
  });

  it('D-194 suspending holds every waiting post, and after --undo nothing goes out by itself', async () => {
    const bad = await workspace();
    const [first, second] = [await bad.target('scheduled'), await bad.target('preflight_passed')];
    const calendar = await bad.queued();
    await prisma.postOnceAlert.create({ data: { organizationId: bad.id, channel: 'email', kind: 'publish_failed', dedupeKey: `test:${randomUUID()}`, payload: {} } });
    expect(await suspension.isSuspended(bad.id)).toBe(false);

    expect(await suspension.suspend(bad.id, 'test', now)).toEqual({ heldTargets: 2, heldPosts: 1 });
    expect(await suspension.isSuspended(bad.id)).toBe(true);
    expect([await state(first), await state(second)]).toEqual(['needs_attention', 'needs_attention']);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: calendar.id } })).state).toBe('DRAFT');
    expect(await prisma.targetTransition.count({ where: { organizationId: bad.id, toState: 'needs_attention' } })).toBe(2);
    expect((await prisma.publishAttempt.findFirstOrThrow({ where: { targetId: first } })).reason).toBe(HELD_REASON);
    expect(await prisma.postOnceAlert.count({ where: { organizationId: bad.id, skippedReason: null } })).toBe(0);

    // a post that fell back into the queue while suspended
    const late = await bad.target();
    expect(await suspension.restore(bad.id)).toEqual({ heldTargets: 1, heldPosts: 0 });
    expect(await suspension.isSuspended(bad.id)).toBe(false);
    const due = await dispatchable();
    for (const id of [first, second, late]) {
      expect(due).not.toContain(id);
      expect(await publishing.claim(id, `claim-${id}`, now, lease, 'worker:test')).toBeNull();
    }
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: bad.id } })).suspendedReason).toBeNull();
  });

  it('D-194 a workspace that is not there counts as suspended', async () => {
    expect(await suspension.isSuspended(randomUUID())).toBe(true);
  });
});

describe.skipIf(!url)('D-193 requests at the cap in Postgres', () => {
  let prisma: PrismaClient;
  let limits: WorkspaceLimitsService;
  const made: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    limits = new WorkspaceLimitsService(new WorkspaceLimitsRepository(holder, holder, holder, holder, holder));
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (!prisma) return;
    for (const organizationId of made) {
      await prisma.integration.deleteMany({ where: { organizationId } });
      await prisma.organization.delete({ where: { id: organizationId } });
    }
    await prisma.$disconnect();
  });

  // one request, as the app does it: ask the cap, then save the channel
  const connect = async (organizationId: string) => {
    const internalId = randomUUID();
    try {
      await limits.mayConnect(organizationId, 'mastodon', internalId, 'Mastodon');
    } catch {
      return false;
    }
    await prisma.integration.create({ data: { organizationId, internalId, name: 'Channel', providerIdentifier: 'mastodon', type: 'social', token: 'not-a-real-token' } });
    return true;
  };
  const atOneBelowTheCap = async () => {
    const org = await prisma.organization.create({ data: { name: `cap-${randomUUID()}` } });
    made.push(org.id);
    for (let i = 0; i < WORKSPACE_LIMITS.channels - 1; i++) expect(await connect(org.id)).toBe(true);
    return org.id;
  };

  it('D-193 one request after another: the cap holds exactly', async () => {
    const id = await atOneBelowTheCap();
    expect(await connect(id)).toBe(true);
    expect(await connect(id)).toBe(false);
    expect(await prisma.integration.count({ where: { organizationId: id } })).toBe(WORKSPACE_LIMITS.channels);
  });

  it.each([2, 5])('D-193 %i requests at the same moment, one below the cap: measured, and never more than that many over', async (parallel) => {
    const id = await atOneBelowTheCap();
    const passed = (await Promise.all(Array.from({ length: parallel }, () => connect(id)))).filter(Boolean).length;
    const total = await prisma.integration.count({ where: { organizationId: id } });
    console.log(`D-193 measured: ${parallel} parallel requests one below the cap of ${WORKSPACE_LIMITS.channels}: ${passed} passed, ${total} channels, ${total - WORKSPACE_LIMITS.channels} over the cap`);
    expect(passed).toBeGreaterThanOrEqual(1);
    // known limit: the count is read outside the write, so at most the parallel requests themselves pass
    expect(total).toBeLessThanOrEqual(WORKSPACE_LIMITS.channels - 1 + parallel);
    // and the next request, alone, is refused
    expect(await connect(id)).toBe(false);
  });
});

describe.skipIf(!url)('D-196 two sign-ups for one invited address at the same moment', () => {
  let prisma: PrismaClient;
  let users: { addressHasAccount(email: string): Promise<boolean> };
  const address = `race-${randomUUID()}@example.test`;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    // an upstream class: loaded by name, so the strict type check stays on PostOnce's own files
    const file = '../../database/prisma/users/users.repository';
    const { UsersRepository } = await import(/* @vite-ignore */ file);
    users = new UsersRepository(holder, holder);
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.deleteMany({ where: { email: address } });
    await prisma.$disconnect();
  });

  // one sign-up, as the app does it: ask whether the address has an account, then make one
  const signUp = async (providerName: 'LOCAL' | 'GOOGLE') => {
    if (await users.addressHasAccount(address)) return 'refused';
    try {
      await prisma.user.create({ data: { email: address, providerName, timezone: 0, password: providerName === 'LOCAL' ? 'x' : null } });
      return 'made';
    } catch {
      return 'refused by the database';
    }
  };

  it('D-196 the form and a provider together: both can pass, which leaves the same person with a spare account; the same way twice cannot', async () => {
    const both = await Promise.all([signUp('LOCAL'), signUp('GOOGLE')]);
    const made = await prisma.user.count({ where: { email: address } });
    console.log(`D-196 measured: form and provider at the same moment: ${JSON.stringify(both)}, ${made} account(s)`);
    // the database only keeps one account per address and way of signing in, so two is the most there can be
    expect(made).toBeGreaterThanOrEqual(1);
    expect(made).toBeLessThanOrEqual(2);
    // afterwards the address is taken for every way of signing in
    expect(await signUp('GOOGLE')).toBe('refused');
    expect(await signUp('LOCAL')).toBe('refused');
    // and the database itself refuses a second account of a kind that is already there
    const { providerName } = await prisma.user.findFirstOrThrow({ where: { email: address }, select: { providerName: true } });
    await expect(prisma.user.create({ data: { email: address, providerName, timezone: 0 } })).rejects.toThrow();
  });
});
