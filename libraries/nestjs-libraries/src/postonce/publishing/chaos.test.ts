import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from './adapter';
import { DEFAULT_LEASE_MS } from './engine';
import { classifyHttpFailure } from './errors';
import { FakeClock, SchedulerHarness } from './testing/harness';
import { MemoryPublishingStore, newTarget } from './testing/memory.store';
import { RecordingPublishAdapter } from './testing/recording.adapter';

/**
 * Chaos tests run the real engine against the in-memory store and a simulated
 * Temporal (harness.ts). Killing Temporal, Redis or the worker for real needs
 * the deployed stack; see docs/NEXT.md "Phase 4 result" for what ran where.
 */

const DUE = '2027-01-15T09:00:00.000Z';
let store: MemoryPublishingStore;
let adapter: RecordingPublishAdapter;
let clock: FakeClock;
let h: SchedulerHarness;

beforeEach(() => {
  store = new MemoryPublishingStore();
  adapter = new RecordingPublishAdapter();
  clock = new FakeClock(new Date(DUE));
  h = new SchedulerHarness(store, new AdapterRegistry([adapter]), clock);
  store.add(newTarget({ id: 't1' }));
});

/** no duplicates, and the target is either live or in front of the owner with an alert */
function assertNoDuplicateNoSilentMiss() {
  for (const posts of adapter.platformPosts.values()) expect(posts.length).toBeLessThanOrEqual(1);
  const t = store.targets.get('t1')!;
  if (t.state !== 'verified') {
    expect(t.state).toBe('needs_attention');
    expect(store.alerts.filter((a) => a.targetId === 't1' && a.channel === 'email')).toHaveLength(1);
  }
}

async function expireLeaseAndTick() {
  clock.advance(DEFAULT_LEASE_MS + 60_000);
  await h.tick();
  await h.tick();
}

describe('AR-2.13 crash at three points: zero duplicates, zero silent misses', () => {
  it('AR-2.13 crash before the call: the lease expires, the call provably never started, it is retried once', async () => {
    store.crashOnMarkCallStarted = true;
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('publishing');
    expect(adapter.publishCalls).toHaveLength(0);
    store.crashOnMarkCallStarted = false;
    h.restartWorker();
    await expireLeaseAndTick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(1);
    expect(adapter.lookupCalls).toHaveLength(0);
    assertNoDuplicateNoSilentMiss();
  });

  it('AR-2.13 crash during the call, post created: the platform is asked, the post is kept, never re-sent', async () => {
    adapter.script('t1', { kind: 'hang', createsPost: true });
    await h.tick();
    h.restartWorker();
    await expireLeaseAndTick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(1);
    assertNoDuplicateNoSilentMiss();
  });

  it('AR-2.13 crash during the call, post not created: the call may still land, so the owner is asked', async () => {
    adapter.script('t1', { kind: 'hang', createsPost: false });
    await h.tick();
    h.restartWorker();
    await expireLeaseAndTick();
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    expect(adapter.publishCalls).toHaveLength(1);
    expect(store.alerts[0].payload.userHint).toMatch(/Check your Bluesky profile/);
    assertNoDuplicateNoSilentMiss();
  });

  it('AR-2.13 crash after the call but before saving: found on the platform, published and verified', async () => {
    store.crashOnTransitionTo = 'published';
    await h.tick();
    expect(h.errors).toHaveLength(1);
    store.crashOnTransitionTo = null;
    h.restartWorker();
    await expireLeaseAndTick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(1);
    assertNoDuplicateNoSilentMiss();
  });

  it('AR-2.13 a platform that cannot say whether the post exists leads to needs_attention, not a resend', async () => {
    adapter.lookupCertain = false;
    adapter.script('t1', { kind: 'hang', createsPost: false });
    await h.tick();
    h.restartWorker();
    await expireLeaseAndTick();
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.13 a worker paused past its lease cannot call the platform after recovery rescheduled the target', async () => {
    const slow = h.newWorker();
    // the slow worker claims, then stalls before the call
    const claim = await store.claim('t1', 'slow-claim', clock.get(), new Date(clock.now.getTime() + DEFAULT_LEASE_MS), 'worker:slow');
    expect(claim).not.toBeNull();
    clock.advance(DEFAULT_LEASE_MS + 60_000);
    await h.tick(); // recovery: call never started -> scheduled -> claimed and published by the healthy worker
    expect(store.targets.get('t1')!.state).toBe('verified');
    // the slow worker wakes up and tries to start its call
    expect(await store.markCallStarted('t1', 'slow-claim', claim!.attemptId, clock.get())).toBe(false);
    expect(slow).toBeTruthy();
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.13 a late success from a superseded claim is recorded, not duplicated', async () => {
    let release!: (v: unknown) => void;
    const gate = new Promise((r) => (release = r));
    const orig = adapter.publish.bind(adapter);
    adapter.publish = async (req) => {
      await gate;
      return orig(req);
    };
    adapter.lookupCertain = false;
    await h.tick(); // claim + call started, then stuck at the gate
    clock.advance(DEFAULT_LEASE_MS + 60_000);
    await h.engine.reconcile(10); // recovery: not found, uncertain -> needs_attention
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    release(undefined);
    await new Promise((r) => setTimeout(r, 10));
    expect(store.targets.get('t1')!.state).toMatch(/published|verified/);
    expect(adapter.totalPosts()).toBe(1);
  });
});

describe('AR-2.13 a post that went out after the owner skipped it is never silent', () => {
  it('AR-2.13 skipped while an old call was still open, then that call succeeds: the owner is told the post is live', async () => {
    let release!: (v: unknown) => void;
    const gate = new Promise((r) => (release = r));
    const orig = adapter.publish.bind(adapter);
    adapter.publish = async (req) => {
      await gate;
      return orig(req);
    };
    adapter.lookupCertain = false;
    await h.tick(); // claim + call started, then stuck at the gate
    clock.advance(DEFAULT_LEASE_MS + 60_000);
    await h.engine.reconcile(10); // recovery: not found, uncertain -> needs_attention
    expect(await h.engine.skip('org_1', 't1', 'user:u1')).toBe(true);
    const before = store.alerts.length;
    release(undefined);
    await new Promise((r) => setTimeout(r, 10));
    expect(store.targets.get('t1')!.state).toBe('skipped');
    expect(adapter.totalPosts()).toBe(1);
    const told = store.alerts.slice(before).filter((a) => a.targetId === 't1');
    expect(told.map((a) => a.channel).sort()).toEqual(['email', 'in_app', 'push']);
    expect(told[0].payload.reason).toBe('You skipped this post, but Bluesky published it after all: an earlier attempt went through late.');
    expect(told[0].payload.userHint).toBe('The post is live on Bluesky. Remove it there if you do not want it.');
  });
});

describe('AR-2.13 an unclear attempt is remembered until the platform has been asked', () => {
  const serverError = classifyHttpFailure({ httpStatus: 503 }, 'Bluesky');

  it('AR-2.13 unclear, then a crash before the next call: the try after that still asks first and keeps the post that landed', async () => {
    adapter.script('t1', { kind: 'fail', failure: serverError, createsPost: false });
    await h.tick(); // attempt 1: 503, not on the platform yet, retry scheduled
    expect(store.targets.get('t1')!.state).toBe('scheduled');
    // attempt 2: asked, still not there, then the worker dies before the call starts
    store.crashOnMarkCallStarted = true;
    clock.set(store.targets.get('t1')!.retryAt!.toISOString());
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('publishing');
    store.crashOnMarkCallStarted = false;
    h.restartWorker();
    // the first call lands after all
    adapter.platformPosts.set('idem_t1', [{ externalId: 'late_1', live: true }]);
    await expireLeaseAndTick();
    expect(store.targets.get('t1')!).toMatchObject({ state: 'verified', externalId: 'late_1' });
    expect(adapter.publishCalls).toHaveLength(1);
    assertNoDuplicateNoSilentMiss();
  });

  it('AR-2.13 unclear, then stopped by a refusal: a retry after the refusal is lifted still asks first', async () => {
    adapter.script('t1', { kind: 'fail', failure: serverError, createsPost: false });
    await h.tick();
    // the platform is turned off for this post before the retry, so the next claim is refused without any platform call
    store.targets.get('t1')!.variantEnabled = false;
    clock.set(store.targets.get('t1')!.retryAt!.toISOString());
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    adapter.platformPosts.set('idem_t1', [{ externalId: 'late_2', live: true }]);
    store.targets.get('t1')!.variantEnabled = true;
    expect(await h.engine.retry('org_1', 't1', 'user:u1')).toBe(true);
    await h.tick();
    expect(store.targets.get('t1')!).toMatchObject({ state: 'verified', externalId: 'late_2' });
    expect(adapter.publishCalls).toHaveLength(1);
  });
});

describe('AR-2.1 and AR-2.2 Postgres drives delivery', () => {
  it('AR-2.1 all workflow state deleted: the reconciler re-dispatches every due target', async () => {
    store.add(newTarget({ id: 't2' }), newTarget({ id: 't3' }));
    h.wipeWorkflowState();
    await h.tick();
    expect(['t1', 't2', 't3'].map((id) => store.targets.get(id)!.state)).toEqual(['verified', 'verified', 'verified']);
  });

  it('AR-2.2 worker killed before the due time, restarted later: publishes once within 2 reconciler ticks', async () => {
    clock.set('2027-01-15T08:55:00Z');
    // worker down: no ticks run from 08:55 to 09:20
    clock.set('2027-01-15T09:20:00Z');
    h.restartWorker();
    await h.tick();
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.2 a tick while the previous publish workflow is still running does not start a second one', async () => {
    adapter.script('t1', { kind: 'hang', createsPost: false });
    await h.tick();
    for (let i = 0; i < 5; i++) {
      clock.advance(60_000);
      await h.tick();
    }
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('Redis restart: the claim path does not use Redis at all', () => {
    const dir = join(__dirname);
    const files = [dir, join(dir, '..', 'alerts')].flatMap((d) =>
      readdirSync(d)
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !statSync(join(d, f)).isDirectory())
        .map((f) => join(d, f)),
    );
    for (const f of files) expect(readFileSync(f, 'utf8')).not.toMatch(/redis/i);
  });
});
