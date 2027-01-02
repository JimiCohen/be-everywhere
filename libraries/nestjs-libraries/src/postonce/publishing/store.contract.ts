import { expect, it } from 'vitest';
import type { PublishingStore, TargetRecord } from './store';
import type { AlertInput } from '../alerts/alerts';

/**
 * The rules every PublishingStore must follow (AR-2.3, AR-2.7, AR-2.13).
 * Run against the in-memory test double always, and against Postgres through
 * the Prisma repository when POSTONCE_TEST_DATABASE_URL is set.
 */
export interface ContractFixture {
  store: PublishingStore;
  /** creates a claimable target with the given overrides and returns its ID */
  seed(partial?: Partial<Pick<TargetRecord, 'dueAt' | 'retryAt' | 'state' | 'organizationId'>>): Promise<string>;
  /** transition log rows of a target */
  transitions(targetId: string): Promise<{ fromState: string | null; toState: string; rawResponse: unknown; attemptId: string | null }[]>;
  attempts(targetId: string): Promise<{ outcome: string | null; httpStatus: number | null; rawCode: string | null; reason: string | null; userHint: string | null; retryable: boolean; callStartedAt: Date | null }[]>;
  alertCount(dedupePrefix: string): Promise<number>;
  orgId: string;
}

const NOW = new Date('2027-01-15T09:00:00Z');
const LEASE = new Date('2027-01-15T09:10:00Z');

const alert = (orgId: string, key: string): AlertInput => ({
  organizationId: orgId,
  kind: 'publish_failed',
  channel: 'email',
  dedupeKey: key,
  payload: { title: 't', reason: 'r', actions: [] },
});

export function publishingStoreContract(setup: () => Promise<ContractFixture>) {
  it('AR-2.3 claims a due target exactly once', async () => {
    const f = await setup();
    const id = await f.seed();
    const first = await f.store.claim(id, 'c1', NOW, LEASE, 'worker:a');
    const second = await f.store.claim(id, 'c2', NOW, LEASE, 'worker:b');
    expect(first?.target.state).toBe('publishing');
    expect(first?.target.claimedBy).toBe('c1');
    expect(first?.target.attemptCount).toBe(1);
    expect(second).toBeNull();
    expect((await f.transitions(id)).map((t) => `${t.fromState}>${t.toState}`)).toEqual(['scheduled>publishing']);
  });

  it('AR-2.3 concurrent claims: exactly one wins', async () => {
    const f = await setup();
    const id = await f.seed();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => f.store.claim(id, `c${i}`, NOW, LEASE, `worker:${i}`)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await f.attempts(id)).toHaveLength(1);
  });

  it('AR-2.3 a target that is not due, or waiting for its retry time, is not claimed', async () => {
    const f = await setup();
    const later = await f.seed({ dueAt: new Date('2027-01-15T10:00:00Z') });
    const backoff = await f.seed({ dueAt: new Date('2027-01-15T08:00:00Z'), retryAt: new Date('2027-01-15T09:05:00Z') });
    expect(await f.store.claim(later, 'c', NOW, LEASE, 'w')).toBeNull();
    expect(await f.store.claim(backoff, 'c', NOW, LEASE, 'w')).toBeNull();
    const due = await f.store.listDispatchable(NOW, 50);
    expect(due.map((t) => t.id)).not.toContain(later);
    expect(due.map((t) => t.id)).not.toContain(backoff);
  });

  it('AR-2.13 only the current claim with a live lease may start the platform call, once', async () => {
    const f = await setup();
    const id = await f.seed();
    const c = (await f.store.claim(id, 'c1', NOW, LEASE, 'w'))!;
    expect(await f.store.markCallStarted(id, 'other', c.attemptId, NOW)).toBe(false);
    expect(await f.store.markCallStarted(id, 'c1', c.attemptId, LEASE)).toBe(false); // lease over
    expect(await f.store.markCallStarted(id, 'c1', c.attemptId, NOW)).toBe(true);
    expect(await f.store.markCallStarted(id, 'c1', c.attemptId, NOW)).toBe(false);
    expect((await f.attempts(id))[0].callStartedAt).not.toBeNull();
  });

  it('AR-2.13 recovery that needs "call not started" loses to a call that started', async () => {
    const f = await setup();
    const id = await f.seed();
    const c = (await f.store.claim(id, 'c1', NOW, LEASE, 'w'))!;
    await f.store.markCallStarted(id, 'c1', c.attemptId, NOW);
    const moved = await f.store.transition({ targetId: id, from: 'publishing', to: 'scheduled', actor: 'reconciler', claimId: 'c1', requireCallNotStarted: true, releaseClaim: true });
    expect(moved).toBe(false);
    expect((await f.store.get(id))!.state).toBe('publishing');
  });

  it('AR-2.7 a transition stores the raw response, finishes the attempt and writes alerts in one go', async () => {
    const f = await setup();
    const id = await f.seed();
    const c = (await f.store.claim(id, 'c1', NOW, LEASE, 'w'))!;
    const raw = { httpStatus: 400, code: 'InvalidRequest', body: { message: 'too long' } };
    const ok = await f.store.transition({
      targetId: id,
      from: 'publishing',
      to: 'failed',
      actor: 'worker:a',
      claimId: 'c1',
      releaseClaim: true,
      raw,
      attempt: { attemptId: c.attemptId, outcome: 'permanent', raw, reason: 'Rejected.', userHint: 'Fix it.', retryable: false },
      alerts: [alert(f.orgId, `contract:${id}:email`), alert(f.orgId, `contract:${id}:email`)],
    });
    expect(ok).toBe(true);
    const t = (await f.store.get(id))!;
    expect(t).toMatchObject({ state: 'failed', claimedBy: null, leaseExpiresAt: null });
    const log = await f.transitions(id);
    expect(log[1]).toMatchObject({ fromState: 'publishing', toState: 'failed', attemptId: c.attemptId });
    expect(log[1].rawResponse).toMatchObject({ httpStatus: 400, code: 'InvalidRequest' });
    expect((await f.attempts(id))[0]).toMatchObject({ outcome: 'permanent', httpStatus: 400, rawCode: 'InvalidRequest', reason: 'Rejected.', userHint: 'Fix it.', retryable: false });
    expect(await f.alertCount(`contract:${id}`)).toBe(1);
  });

  it('AR-2.13 a post on the platform belongs to one target: another one of the channel has it, by ID or by address', async () => {
    const f = await setup();
    const id = await f.seed({});
    const other = await f.seed({});
    const { integrationId } = (await f.store.get(id))!;
    await f.store.claim(other, 'c1', NOW, LEASE, 'w');
    await f.store.transition({ targetId: other, from: 'publishing', to: 'published', actor: 'w', claimId: 'c1', releaseClaim: true, patch: { externalId: `ext-${other}`, permalink: `https://example.com/${other}` } });
    const held = (targetId: string, externalId: string, permalink?: string) => f.store.heldByOther({ targetId, integrationId }, { externalId, permalink });
    expect(await held(id, `ext-${other}`)).toBe(true);
    expect(await held(id, 'container', `https://example.com/${other}`)).toBe(true);
    expect(await held(other, `ext-${other}`)).toBe(false);
    expect(await held(id, 'new', 'https://example.com/new')).toBe(false);
  });

  it('AR-2.13 the last attempt that says something about the platform passes over attempts stopped before any call', async () => {
    const f = await setup();
    const id = await f.seed({});
    expect(await f.store.lastPlatformAttempt(id)).toBeNull();
    // attempt 1: the call started and the answer was unclear
    const a = (await f.store.claim(id, 'c1', NOW, LEASE, 'w'))!;
    expect(await f.store.markCallStarted(id, 'c1', a.attemptId, NOW)).toBe(true);
    await f.store.transition({
      targetId: id,
      from: 'publishing',
      to: 'scheduled',
      actor: 'worker:a',
      claimId: 'c1',
      releaseClaim: true,
      patch: { retryAt: NOW },
      attempt: { attemptId: a.attemptId, outcome: 'unknown', raw: { httpStatus: 503 }, retryable: true },
    });
    // attempt 2, a minute later: stopped before any call (a lease that ran out)
    const b = (await f.store.claim(id, 'c2', new Date(NOW.getTime() + 60_000), LEASE, 'w'))!;
    await f.store.transition({
      targetId: id,
      from: 'publishing',
      to: 'scheduled',
      actor: 'reconciler',
      claimId: 'c2',
      releaseClaim: true,
      patch: { retryAt: NOW },
      attempt: { attemptId: b.attemptId, outcome: 'transient', raw: { code: 'lease_expired' }, retryable: true },
    });
    expect((await f.store.lastAttempt(id))!.id).toBe(b.attemptId);
    expect(await f.store.lastPlatformAttempt(id)).toMatchObject({ id: a.attemptId, outcome: 'unknown' });
  });

  it('AR-2.6 a transition from the wrong state, or under a lost claim, writes nothing', async () => {
    const f = await setup();
    const id = await f.seed();
    await f.store.claim(id, 'c1', NOW, LEASE, 'w');
    expect(await f.store.transition({ targetId: id, from: 'scheduled', to: 'skipped', actor: 'x' })).toBe(false);
    expect(await f.store.transition({ targetId: id, from: 'publishing', to: 'published', actor: 'x', claimId: 'c2' })).toBe(false);
    expect(await f.transitions(id)).toHaveLength(1);
  });

  it('AR-0.1 a scoped read or write from another organization sees nothing', async () => {
    const f = await setup();
    const id = await f.seed();
    expect(await f.store.get(id, 'some-other-org')).toBeNull();
    expect(await f.store.transition({ targetId: id, organizationId: 'some-other-org', from: 'scheduled', to: 'skipped', actor: 'user:x' })).toBe(false);
    expect((await f.store.get(id, f.orgId))!.state).toBe('scheduled');
  });

  it('D-226 the result of a check before a post is written only for the version that was checked', async () => {
    const f = await setup();
    const id = await f.seed();
    const checked = (await f.store.get(id))!;
    const key = `contract:preflight:${Math.random()}`;
    for (const other of [{ approvedContentHash: 'another' }, { dueAt: new Date(NOW.getTime() + 1) }]) {
      expect(await f.store.markPreflight({ ...checked, ...other }, 'day', NOW, [alert(f.orgId, key)])).toBe(false);
      expect(await f.store.transition({ targetId: id, from: 'scheduled', to: 'preflight_passed', actor: 'preflight', checked: { ...checked, ...other } })).toBe(false);
    }
    expect(await f.store.get(id)).toMatchObject({ state: 'scheduled', preflightDayAt: null });
    expect(await f.alertCount(key)).toBe(0);
    expect(await f.store.markPreflight(checked, 'day', NOW, [alert(f.orgId, key)])).toBe(true);
    expect(await f.alertCount(key)).toBe(1);
    expect(await f.store.transition({ targetId: id, from: 'scheduled', to: 'preflight_passed', actor: 'preflight', checked })).toBe(true);
  });

  it('AR-2.13 expired leases are listed for recovery', async () => {
    const f = await setup();
    const id = await f.seed();
    await f.store.claim(id, 'c1', NOW, LEASE, 'w');
    expect((await f.store.listExpiredLeases(NOW, 50)).map((t) => t.id)).not.toContain(id);
    expect((await f.store.listExpiredLeases(new Date(LEASE.getTime() + 1), 50)).map((t) => t.id)).toContain(id);
  });

  it('AR-2.8 alerts outside a state change are written once per dedupe key', async () => {
    const f = await setup();
    const key = `contract:extra:${Math.random()}`;
    await f.store.addAlerts([alert(f.orgId, key)]);
    await f.store.addAlerts([alert(f.orgId, key)]);
    expect(await f.alertCount(key)).toBe(1);
  });
}
