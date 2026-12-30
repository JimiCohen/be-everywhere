import { beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from './adapter';
import { classifyHttpFailure, MAX_TRANSIENT_ATTEMPTS } from './errors';
import { LATE_LIMIT_MS, VERIFY_WINDOW_MS } from './engine';
import { dailyOccurrences } from './wall-clock';
import { FakeClock, SchedulerHarness } from './testing/harness';
import { MemoryPublishingStore, newTarget } from './testing/memory.store';
import { RecordingPublishAdapter } from './testing/recording.adapter';

const DUE = '2027-01-15T09:00:00.000Z';
const permanent = classifyHttpFailure({ httpStatus: 400, code: 'InvalidRequest', body: { message: 'too long' } }, 'Bluesky');
const rateLimited = classifyHttpFailure({ httpStatus: 429 }, 'Bluesky');
const serverError = classifyHttpFailure({ httpStatus: 503 }, 'Bluesky');

let store: MemoryPublishingStore;
let adapter: RecordingPublishAdapter;
let clock: FakeClock;
let h: SchedulerHarness;

beforeEach(() => {
  store = new MemoryPublishingStore();
  adapter = new RecordingPublishAdapter();
  clock = new FakeClock(new Date(DUE));
  h = new SchedulerHarness(store, new AdapterRegistry([adapter]), clock);
});

const transitionsOf = (id: string) => store.transitions.filter((t) => t.targetId === id).map((t) => `${t.fromState}>${t.toState}`);

describe('AR-2.3 exactly-once claim', () => {
  it('AR-2.3 two workers claim the same target, one wins, the platform is called once', async () => {
    store.add(newTarget({ id: 't1' }));
    const a = h.newWorker();
    const b = h.newWorker();
    const [ra, rb] = await Promise.all([a.publish('t1'), b.publish('t1')]);
    expect([ra.status, rb.status].sort()).toEqual(['not_claimed', 'published']);
    expect(adapter.publishCalls).toHaveLength(1);
    expect(adapter.totalPosts()).toBe(1);
  });

  it('AR-2.3 ten workers racing still call the platform once', async () => {
    store.add(newTarget({ id: 't1' }));
    const workers = Array.from({ length: 10 }, () => h.newWorker());
    await Promise.all(workers.map((w) => w.publish('t1')));
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.3 a target that is not due yet is not claimed', async () => {
    store.add(newTarget({ id: 't1', dueAt: new Date('2027-01-15T10:00:00Z') }));
    expect((await h.engine.publish('t1')).status).toBe('not_claimed');
    expect(adapter.publishCalls).toHaveLength(0);
  });

  it('AR-2.3 a published target is never claimed again', async () => {
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    await h.tick();
    await h.engine.publish('t1');
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.3 the same post, account and occurrence cannot be stored twice', () => {
    store.add(newTarget({ id: 't1', postId: 'p', integrationId: 'i', occurrenceKey: '2027-01-15' }));
    expect(() => store.add(newTarget({ id: 't2', postId: 'p', integrationId: 'i', occurrenceKey: '2027-01-15' }))).toThrow(/Unique/);
  });

  it('AR-8.7 the adapter receives IDs, the idempotency key and the approval hash only', async () => {
    store.add(newTarget({ id: 't1' }));
    await h.engine.publish('t1');
    expect(Object.keys(adapter.publishCalls[0]).sort()).toEqual(['approvedContentHash', 'idempotencyKey', 'integrationId', 'organizationId', 'postId', 'targetId']);
  });
});

describe('AR-2.6, AR-2.7, AR-2.10 happy path', () => {
  it('AR-2.10 a post is verified only once the live permalink is stored', async () => {
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    const t = store.targets.get('t1')!;
    expect(t.state).toBe('verified');
    expect(t.permalink).toMatch(/^https:\/\/bsky\.app\//);
    expect(transitionsOf('t1')).toEqual(['scheduled>publishing', 'publishing>published', 'published>verified']);
  });

  it('AR-2.7 every transition after the claim carries the raw platform response', async () => {
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    const logged = store.transitions.filter((t) => t.targetId === 't1' && t.fromState !== 'scheduled');
    expect(logged.every((t) => t.rawResponse !== null)).toBe(true);
  });

  it('AR-2.10 a missing permalink leaves the target at published, then needs_attention after the window', async () => {
    adapter.liveOnVerify = false;
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('published');
    clock.advance(VERIFY_WINDOW_MS - 60_000);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('published');
    clock.advance(2 * 60_000);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    expect(store.alerts.filter((a) => a.targetId === 't1').map((a) => a.channel).sort()).toEqual(['email', 'in_app', 'push']);
  });

  it('AR-2.10 the link of another post of the same channel does not verify this one', async () => {
    store.add(newTarget({ id: 't1', integrationId: 'int_1' }));
    const verify = adapter.verify.bind(adapter);
    let link = '';
    adapter.verify = async (req) => {
      const res = await verify(req);
      return res.kind === 'live' && link ? { ...res, permalink: link } : res;
    };
    await h.tick();
    link = store.targets.get('t1')!.permalink!;
    store.add(newTarget({ id: 't2', integrationId: 'int_1' }));
    await h.tick();
    expect(store.targets.get('t2')).toMatchObject({ state: 'published' });
    clock.advance(VERIFY_WINDOW_MS + 60_000);
    await h.tick();
    expect(store.targets.get('t2')!.state).toBe('needs_attention');
  });

  it('AR-2.10 a processing post is verified by the reconciler once live', async () => {
    adapter.script('t1', { kind: 'processing' });
    adapter.liveOnVerify = false;
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('processing');
    adapter.liveOnVerify = true;
    clock.advance(60_000);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(transitionsOf('t1')).toEqual(['scheduled>publishing', 'publishing>processing', 'processing>published', 'published>verified']);
  });
});

describe('AR-2.7, AR-2.8 failures are recorded and alerted', () => {
  it('AR-2.7 a failed publish leaves an attempt with raw code, HTTP status, reason, hint and retryable flag', async () => {
    adapter.script('t1', { kind: 'fail', failure: permanent });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    const att = store.attempts.find((a) => a.targetId === 't1')!;
    expect(att).toMatchObject({ httpStatus: 400, rawCode: 'InvalidRequest', retryable: false, outcome: 'permanent' });
    expect(att.reason).toContain('Bluesky');
    expect(att.userHint).toBeTruthy();
    expect(att.rawResponse).toMatchObject({ body: { message: 'too long' } });
  });

  it('AR-2.8 a permanent error makes exactly one email and one push alert with a retry URL', async () => {
    adapter.script('t1', { kind: 'fail', failure: permanent });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('failed');
    const email = store.alerts.filter((a) => a.channel === 'email');
    const push = store.alerts.filter((a) => a.channel === 'push');
    expect(email).toHaveLength(1);
    expect(push).toHaveLength(1);
    for (const a of [...email, ...push]) {
      expect(a.payload.actions.find((x) => x.kind === 'retry')!.url).toContain('target=t1&action=retry');
      expect(a.payload.actions.find((x) => x.kind === 'reschedule')).toBeTruthy();
    }
  });

  it('AR-2.8 a target with no publisher for its platform needs attention and alerts, it never fakes success', async () => {
    store.add(newTarget({ id: 't1', platform: 'mastodon' }));
    await h.tick();
    const t = store.targets.get('t1')!;
    expect(t.state).toBe('needs_attention');
    expect(store.alerts.filter((a) => a.targetId === 't1')).toHaveLength(3);
    expect(store.alerts[0].payload.reason).toContain('cannot publish to');
  });
});

describe('AR-2.9 transient errors back off, permanent errors stop', () => {
  it('AR-2.9 a rate limit goes back to scheduled with a later retry time and no alert', async () => {
    adapter.script('t1', { kind: 'fail', failure: rateLimited });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    const t = store.targets.get('t1')!;
    expect(t.state).toBe('scheduled');
    expect(t.retryAt!.getTime()).toBeGreaterThan(clock.now.getTime());
    expect(store.alerts).toHaveLength(0);
    clock.set(t.retryAt!.toISOString());
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(2);
  });

  it(`AR-2.9 after ${MAX_TRANSIENT_ATTEMPTS} transient errors the target fails and alerts`, async () => {
    adapter.script('t1', ...Array.from({ length: MAX_TRANSIENT_ATTEMPTS }, () => ({ kind: 'fail' as const, failure: rateLimited })));
    store.add(newTarget({ id: 't1' }));
    for (let i = 0; i < 200 && store.targets.get('t1')!.state !== 'failed'; i++) {
      clock.advance(60_000);
      await h.tick();
    }
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect(adapter.publishCalls).toHaveLength(MAX_TRANSIENT_ATTEMPTS);
    expect(store.alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
  });

  it('AR-2.13 a 503 is not re-sent blindly: the platform is asked first and a found post is kept', async () => {
    adapter.script('t1', { kind: 'fail', failure: serverError, createsPost: true });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(adapter.lookupCalls).toHaveLength(1);
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(1);
    expect(adapter.totalPosts()).toBe(1);
  });

  it('AR-2.13 a 503 with the post certainly absent retries, and asks again just before the retry', async () => {
    adapter.script('t1', { kind: 'fail', failure: serverError, createsPost: false });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('scheduled');
    // the post lands late on the platform side
    adapter.platformPosts.set('idem_t1', [{ externalId: 'late_1', live: true }]);
    clock.set(store.targets.get('t1')!.retryAt!.toISOString());
    await h.tick();
    expect(adapter.publishCalls).toHaveLength(1);
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(store.targets.get('t1')!.externalId).toBe('late_1');
  });

  it('AR-2.13 a 503 when the platform cannot say needs attention in plain words', async () => {
    adapter.lookupCertain = false;
    adapter.script('t1', { kind: 'fail', failure: serverError });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    expect(store.alerts[0].payload.userHint).toMatch(/Check your Bluesky profile/);
  });

  it('AR-2.13 an answer nobody can explain, with the post certainly absent, is not sent again without a person', async () => {
    adapter.script('t1', { kind: 'fail', failure: classifyHttpFailure({ code: 'no_post_id' }, 'Bluesky'), createsPost: false });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    clock.advance(20 * 60_000);
    await h.tick();
    expect(adapter.publishCalls).toHaveLength(1);
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    expect(store.attempts[0].outcome).toBe('unknown');
    expect(store.alerts[0].payload.userHint).toMatch(/if not, retry/);
  });

  it('AR-3.4 an auth error alerts with a reconnect action', async () => {
    adapter.script('t1', { kind: 'fail', failure: classifyHttpFailure({ httpStatus: 401 }, 'Bluesky') });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.alerts[0].payload.actions.map((a) => a.kind)).toContain('reconnect');
  });

  it('AR-2.9 an exception thrown by an adapter is classified, not lost', async () => {
    adapter.script('t1', { kind: 'throw', error: Object.assign(new Error('bad'), { type: 'bad_body' }) });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect(h.errors).toHaveLength(0);
  });
});

describe('AR-2.12 one target failing never blocks the others', () => {
  it('AR-2.12 three targets, one mocked failure, two reach verified', async () => {
    store.add(newTarget({ id: 'a', postId: 'p' }), newTarget({ id: 'b', postId: 'p' }), newTarget({ id: 'c', postId: 'p' }));
    adapter.script('b', { kind: 'fail', failure: permanent });
    await h.tick();
    expect(['a', 'b', 'c'].map((id) => store.targets.get(id)!.state)).toEqual(['verified', 'failed', 'verified']);
  });

  it('AR-2.12 an adapter that throws on one target does not stop the others in the same tick', async () => {
    store.add(newTarget({ id: 'a', postId: 'p' }), newTarget({ id: 'b', postId: 'p' }), newTarget({ id: 'c', postId: 'p' }));
    adapter.script('a', { kind: 'throw', error: new TypeError('boom') });
    await h.tick();
    expect(store.targets.get('b')!.state).toBe('verified');
    expect(store.targets.get('c')!.state).toBe('verified');
  });
});

describe('Failure centre actions', () => {
  beforeEach(async () => {
    adapter.script('t1', { kind: 'fail', failure: permanent });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
  });

  it('retry moves a failed target back to scheduled, due now, and it publishes', async () => {
    expect(await h.engine.retry('org_1', 't1', 'user:u1')).toBe(true);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
  });

  it('AR-0.1 another organization cannot retry, reschedule or close the target', async () => {
    expect(await h.engine.retry('org_2', 't1', 'user:x')).toBe(false);
    expect(await h.engine.markDoneManually('org_2', 't1', 'user:x')).toBe(false);
    expect(await h.engine.reschedule('org_2', 't1', { timeZone: 'UTC', localTime: '2027-01-16T09:00', dueAt: new Date('2027-01-16T09:00:00Z'), adjusted: null }, 'user:x')).toBe(false);
    expect(store.targets.get('t1')!.state).toBe('failed');
  });

  it('AR-2.6 skip closes a failed target for good: it leaves the Failure centre and is never sent', async () => {
    expect(await h.engine.skip('org_1', 't1', 'user:u1')).toBe(true);
    expect(store.targets.get('t1')!.state).toBe('skipped');
    expect(store.transitions.at(-1)).toMatchObject({ fromState: 'failed', toState: 'skipped', actor: 'user:u1', note: 'skipped by the owner' });
    adapter.script('t1', { kind: 'ok' });
    await h.runUntil('2027-01-15T09:10:00Z');
    expect(store.targets.get('t1')!.state).toBe('skipped');
    expect(adapter.publishCalls).toHaveLength(1);
    // a skipped target takes no more actions
    expect(await h.engine.retry('org_1', 't1', 'user:u1')).toBe(false);
    expect(await h.engine.skip('org_1', 't1', 'user:u1')).toBe(false);
  });

  it('AR-2.6 a post that needs a check can be skipped too, and one that is only scheduled cannot be skipped from here', async () => {
    store.add(newTarget({ id: 't2', approvalStatus: 'pending' }), newTarget({ id: 't3', dueAt: new Date('2027-01-16T09:00:00Z') }));
    await h.tick();
    expect(store.targets.get('t2')!.state).toBe('needs_attention');
    expect(await h.engine.skip('org_1', 't2', 'user:u1')).toBe(true);
    expect(store.targets.get('t2')!.state).toBe('skipped');
    expect(await h.engine.skip('org_1', 't3', 'user:u1')).toBe(false);
    expect(store.targets.get('t3')!.state).toBe('scheduled');
  });

  it('D-171 a post that is waiting can be cancelled before its time, and is then never sent', async () => {
    store.add(newTarget({ id: 't4', dueAt: new Date('2027-01-16T09:00:00Z') }), newTarget({ id: 't5', state: 'preflight_passed', dueAt: new Date('2027-01-16T09:00:00Z') }));
    for (const id of ['t4', 't5']) {
      const fromState = store.targets.get(id)!.state;
      expect(await h.engine.cancel('org_1', id, 'user:u1')).toBe(true);
      expect(store.targets.get(id)!.state).toBe('skipped');
      expect(store.transitions.at(-1)).toMatchObject({ targetId: id, fromState, toState: 'skipped', actor: 'user:u1', note: 'cancelled by the owner' });
    }
    const calls = adapter.publishCalls.length;
    await h.runUntil('2027-01-16T09:10:00Z');
    expect(adapter.publishCalls).toHaveLength(calls);
    expect(await h.engine.cancel('org_1', 't4', 'user:u1')).toBe(false);
  });

  it('D-175 a cancel holds when the last check passes at that very moment, and still loses to a post that is going out', async () => {
    const read = store.get.bind(store);
    for (const [id, moved, cancelled] of [['r1', 'preflight_passed', true], ['r2', 'publishing', false]] as const) {
      store.add(newTarget({ id, dueAt: new Date('2027-01-16T09:00:00Z') }));
      let first = true;
      // the check runs between the read and the write of the cancel
      store.get = async (...args: Parameters<typeof read>) => {
        const target = await read(...args);
        const seen = target && { ...target };
        if (first) store.targets.get(id)!.state = moved;
        first = false;
        return seen;
      };
      expect(await h.engine.cancel('org_1', id, 'channel removed')).toBe(cancelled);
      expect(store.targets.get(id)!.state).toBe(cancelled ? 'skipped' : 'publishing');
    }
    store.get = read;
  });

  it('D-171 only a waiting post can be cancelled: not one that failed, is going out or is live, and not by another organization', async () => {
    expect(await h.engine.cancel('org_1', 't1', 'user:u1')).toBe(false);
    for (const state of ['publishing', 'processing', 'published', 'verified', 'needs_attention'] as const) {
      store.add(newTarget({ id: `s_${state}`, state, dueAt: new Date('2027-01-16T09:00:00Z') }));
      expect(await h.engine.cancel('org_1', `s_${state}`, 'user:u1')).toBe(false);
      expect(store.targets.get(`s_${state}`)!.state).toBe(state);
    }
    store.add(newTarget({ id: 't6', dueAt: new Date('2027-01-16T09:00:00Z') }));
    expect(await h.engine.cancel('org_2', 't6', 'user:x')).toBe(false);
    expect(store.targets.get('t6')!.state).toBe('scheduled');
  });

  it('AR-0.1 another organization cannot skip the target', async () => {
    expect(await h.engine.skip('org_2', 't1', 'user:x')).toBe(false);
    expect(store.targets.get('t1')!.state).toBe('failed');
  });

  it('AR-2.14 reschedule stores the new wall-clock time and instant and resets preflight', async () => {
    const ok = await h.engine.reschedule(
      'org_1',
      't1',
      { timeZone: 'Europe/London', localTime: '2027-01-16T09:00', dueAt: new Date('2027-01-16T09:00:00Z'), adjusted: null },
      'user:u1',
    );
    expect(ok).toBe(true);
    const t = store.targets.get('t1')!;
    expect(t).toMatchObject({ state: 'scheduled', localTime: '2027-01-16T09:00', retryAt: null, preflightDayAt: null, preflightFinalAt: null });
  });
});

describe('AR-2.5 fake clock across daylight saving', () => {
  it('AR-2.5 a daily 01:30 New York post publishes exactly once per day across fall-back, at the first 01:30', async () => {
    const occ = dailyOccurrences('2027-11-06T01:30', 'America/New_York', 3);
    for (const o of occ) {
      store.add(newTarget({ id: `d${o.occurrenceKey}`, postId: 'daily', integrationId: 'i', occurrenceKey: o.occurrenceKey, idempotencyKey: `k${o.occurrenceKey}`, dueAt: o.dueAt, localTime: o.localTime, timeZone: o.timeZone }));
    }
    clock.set('2027-11-06T00:00:00Z');
    await h.runUntil('2027-11-09T00:00:00Z');
    expect(adapter.publishCalls).toHaveLength(3);
    const nov7 = store.transitions.find((t) => t.targetId === 'd2027-11-07' && t.toState === 'publishing')!;
    expect(nov7.at.toISOString()).toBe('2027-11-07T05:30:00.000Z');
  });

  it('AR-2.5 a daily 02:30 New York post publishes once on the spring-forward day, at 03:00 EDT', async () => {
    const occ = dailyOccurrences('2027-03-14T02:30', 'America/New_York', 1);
    store.add(newTarget({ id: 's', dueAt: occ[0].dueAt, occurrenceKey: occ[0].occurrenceKey }));
    clock.set('2027-03-14T05:00:00Z');
    await h.runUntil('2027-03-14T09:00:00Z');
    expect(adapter.publishCalls).toHaveLength(1);
    expect(store.transitions.find((t) => t.toState === 'publishing')!.at.toISOString()).toBe('2027-03-14T07:00:00.000Z');
  });
});

describe('AR-2.13 a retry never resends a post that may already be live', () => {
  it('AR-2.13 published but never verified, then retried: the platform is asked first and the post is not sent again', async () => {
    adapter.liveOnVerify = false;
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    clock.advance(VERIFY_WINDOW_MS + 60_000);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    expect(await h.engine.retry('org_1', 't1', 'user:u1')).toBe(true);
    await h.tick();
    expect(adapter.lookupCalls.length).toBeGreaterThan(0);
    expect(adapter.publishCalls).toHaveLength(1);
    expect(adapter.totalPosts()).toBe(1);
    expect(store.targets.get('t1')!.state).not.toBe('scheduled');
  });

  it('AR-2.13 a lookup gets the platform ID of the last call when that call answered', async () => {
    adapter.liveOnVerify = false;
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    clock.advance(VERIFY_WINDOW_MS + 60_000);
    await h.tick();
    await h.engine.retry('org_1', 't1', 'user:u1');
    await h.tick();
    expect(adapter.lookupCalls.map((c) => c.externalId)).toEqual(['ext_t1_1']);
  });

  it('AR-2.13 after a call that did not answer, a lookup never asks with the ID of an earlier post', async () => {
    adapter.script('t1', { kind: 'fail', failure: serverError, createsPost: false });
    store.add(newTarget({ id: 't1', externalId: 'ext_of_an_earlier_try' }));
    await h.tick();
    clock.advance(60_000);
    await h.tick();
    expect(adapter.lookupCalls.length).toBeGreaterThan(1);
    expect(adapter.lookupCalls.every((c) => c.externalId === undefined)).toBe(true);
  });

  it(`AR-2.13 after ${MAX_TRANSIENT_ATTEMPTS} unclear errors the failure keeps "unknown", so a manual retry asks first`, async () => {
    adapter.script('t1', ...Array.from({ length: MAX_TRANSIENT_ATTEMPTS }, () => ({ kind: 'fail' as const, failure: serverError, createsPost: false })));
    store.add(newTarget({ id: 't1' }));
    for (let i = 0; i < 200 && store.targets.get('t1')!.state !== 'failed'; i++) {
      clock.advance(60_000);
      await h.tick();
    }
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect((await store.lastAttempt('t1'))!.outcome).toBe('unknown');
    // the last attempt lands late on the platform side
    adapter.platformPosts.set('idem_t1', [{ externalId: 'late_1', live: true }]);
    expect(await h.engine.retry('org_1', 't1', 'user:u1')).toBe(true);
    await h.tick();
    expect(adapter.publishCalls).toHaveLength(MAX_TRANSIENT_ATTEMPTS);
    expect(store.targets.get('t1')!.externalId).toBe('late_1');
  });
});

describe('AR-5.2 the publisher refuses what is not approved or turned off', () => {
  it('AR-5.2 a target waiting for approval is refused at the claim, alerts, and the platform is never called', async () => {
    store.add(newTarget({ id: 't1', approvalStatus: 'pending' }));
    await h.tick();
    expect(adapter.publishCalls).toHaveLength(0);
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    expect(store.alerts.filter((a) => a.targetId === 't1').map((a) => a.channel).sort()).toEqual(['email', 'in_app', 'push']);
    // D-163: the hint names only what the person can do; a stored post cannot be approved again
    expect(store.alerts[0].payload.userHint).toBe('Skip this post, then write it again in Schedule and approve it there.');
  });

  it('AR-5.2 a turned-off platform version is refused the same way', async () => {
    store.add(newTarget({ id: 't1', variantEnabled: false }));
    await h.tick();
    expect(adapter.publishCalls).toHaveLength(0);
    expect(store.targets.get('t1')!.state).toBe('needs_attention');
    // D-163: there is no switch for a stored post either
    expect(store.alerts[0].payload.userHint).toBe('Skip this post. To post it on Bluesky after all, write it again in Schedule.');
  });

  it('AR-5.2 approved targets and targets with no approval step publish', async () => {
    // an approval always carries the hash of what was approved (AR-5.3, D-074)
    store.add(newTarget({ id: 't1', approvalStatus: 'approved', approvedContentHash: 'hash_approved' }), newTarget({ id: 't2', approvalStatus: null }));
    await h.tick();
    expect(adapter.publishCalls).toHaveLength(2);
  });
});

describe('D-164 a post is never sent late by surprise', () => {
  const HOUR_MS = 60 * 60_000;
  const TOO_LATE = 'Be Everywhere could not send this Bluesky post within 30 minutes of its time, so it did not send it late.';
  const lastAttempt = (id: string) => store.attempts.filter((a) => a.targetId === id).at(-1)!;

  it('AR-2.2 the limit is 30 minutes: an outage shorter than that still publishes, as AR-2.2 requires', () => {
    expect(LATE_LIMIT_MS).toBe(30 * 60_000);
  });

  it('AR-2.2 a post found three hours after its time is not sent: it stops, says why in plain words, and alerts', async () => {
    store.add(newTarget({ id: 't1' }));
    clock.advance(3 * HOUR_MS); // nothing ran in between
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect(adapter.publishCalls).toHaveLength(0);
    expect(lastAttempt('t1')).toMatchObject({
      outcome: 'refused',
      rawCode: 'too_late',
      reason: TOO_LATE,
      userHint: 'Retry now to post it anyway, or move it to the next open slot.',
      retryable: false,
    });
    expect(store.alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
    expect(store.alerts[0].payload).toMatchObject({ reason: TOO_LATE });
    // it stays stopped: later ticks do not send it either
    await h.runUntil('2027-01-15T13:00:00Z');
    expect(adapter.publishCalls).toHaveLength(0);
  });

  it('AR-2.2 exactly at the limit the post still goes out, one minute past it does not', async () => {
    store.add(newTarget({ id: 't1' }), newTarget({ id: 't2', dueAt: new Date(Date.parse(DUE) - 60_000) }));
    clock.advance(LATE_LIMIT_MS);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(store.targets.get('t2')!.state).toBe('failed');
    expect(adapter.publishCalls.map((c) => c.targetId)).toEqual(['t1']);
  });

  it('AR-2.8 a retry the owner asks for is sent however old the post is: the limit then counts from the retry', async () => {
    store.add(newTarget({ id: 't1' }));
    clock.advance(3 * HOUR_MS);
    await h.tick();
    expect(await h.engine.retry('org_1', 't1', 'user:u1')).toBe(true);
    expect(store.targets.get('t1')!.retryRequestedAt).toEqual(clock.now);
    clock.advance(10 * 60_000);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.8 a retry that then waits more than 30 minutes is stopped again, and says it counted from the retry', async () => {
    store.add(newTarget({ id: 't1' }));
    clock.advance(3 * HOUR_MS);
    await h.tick();
    await h.engine.retry('org_1', 't1', 'user:u1');
    clock.advance(LATE_LIMIT_MS + 60_000);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect(adapter.publishCalls).toHaveLength(0);
    expect(lastAttempt('t1').reason).toBe('Be Everywhere could not send this Bluesky post within 30 minutes of your retry, so it did not send it late.');
  });

  it('AR-2.14 moving the post to a new time starts the count from that time', async () => {
    store.add(newTarget({ id: 't1' }));
    clock.advance(3 * HOUR_MS);
    await h.tick();
    await h.engine.retry('org_1', 't1', 'user:u1');
    clock.advance(LATE_LIMIT_MS + 60_000);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('failed');
    const slot = { timeZone: 'Europe/London', localTime: '2027-01-16T09:00', dueAt: new Date('2027-01-16T09:00:00Z'), adjusted: null };
    expect(await h.engine.reschedule('org_1', 't1', slot, 'user:u1')).toBe(true);
    expect(store.targets.get('t1')!.retryRequestedAt).toBeNull();
    clock.set('2027-01-16T09:20:00Z');
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.9 automatic retries stop when the next one would land past the limit, and the reason says so', async () => {
    adapter.script('t1', { kind: 'fail', failure: classifyHttpFailure({ httpStatus: 429, retryAfterSec: 3600 }, 'Bluesky') });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect(adapter.publishCalls).toHaveLength(1);
    expect(lastAttempt('t1').reason).toBe(
      'Bluesky asked Be Everywhere to slow down. Be Everywhere stopped trying, because the next try would be more than 30 minutes after its time.',
    );
    expect(lastAttempt('t1').userHint).toBe('Retry now to post it anyway, or move it to the next open slot.');
    expect(store.alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
  });

  it('AR-2.9 a retry that still fits inside the limit is scheduled as before', async () => {
    adapter.script('t1', { kind: 'fail', failure: classifyHttpFailure({ httpStatus: 429, retryAfterSec: 600 }, 'Bluesky') });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('scheduled');
    clock.set(store.targets.get('t1')!.retryAt!.toISOString());
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('verified');
  });

  it(`AR-2.9 a post that stops after ${MAX_TRANSIENT_ATTEMPTS} tries no longer says "nothing to do": it names the buttons`, async () => {
    adapter.script('t1', ...Array.from({ length: MAX_TRANSIENT_ATTEMPTS }, () => ({ kind: 'fail' as const, failure: rateLimited })));
    store.add(newTarget({ id: 't1' }));
    for (let i = 0; i < 200 && store.targets.get('t1')!.state !== 'failed'; i++) {
      clock.advance(30_000);
      await h.tick();
    }
    expect(lastAttempt('t1').reason).toBe(`Bluesky asked Be Everywhere to slow down. Be Everywhere tried ${MAX_TRANSIENT_ATTEMPTS} times.`);
    expect(lastAttempt('t1').userHint).toBe('Retry now to post it anyway, or move it to the next open slot.');
  });

  it('AR-2.13 a post that may already be live is looked up before the limit is applied: found, it is kept', async () => {
    adapter.script('t1', { kind: 'fail', failure: serverError, createsPost: false });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    adapter.platformPosts.set('idem_t1', [{ externalId: 'late_1', live: true }]);
    clock.advance(3 * HOUR_MS);
    await h.tick();
    expect(store.targets.get('t1')!).toMatchObject({ state: 'verified', externalId: 'late_1' });
    expect(adapter.publishCalls).toHaveLength(1);
  });

  it('AR-2.13 not found and too late: it is not sent, and a later retry still asks the platform first', async () => {
    adapter.script('t1', { kind: 'fail', failure: serverError, createsPost: false });
    store.add(newTarget({ id: 't1' }));
    await h.tick();
    clock.advance(3 * HOUR_MS);
    await h.tick();
    expect(store.targets.get('t1')!.state).toBe('failed');
    expect(adapter.publishCalls).toHaveLength(1);
    expect(lastAttempt('t1')).toMatchObject({ outcome: 'refused', rawCode: 'too_late', reason: TOO_LATE });
    const lookups = adapter.lookupCalls.length;
    // the first call landed after all
    adapter.platformPosts.set('idem_t1', [{ externalId: 'late_2', live: true }]);
    await h.engine.retry('org_1', 't1', 'user:u1');
    await h.tick();
    expect(adapter.lookupCalls.length).toBeGreaterThan(lookups);
    expect(store.targets.get('t1')!).toMatchObject({ state: 'verified', externalId: 'late_2' });
    expect(adapter.publishCalls).toHaveLength(1);
  });
});
