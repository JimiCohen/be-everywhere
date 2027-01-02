import { beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from './adapter';
import {
  PREFLIGHT_DAY_MS,
  PREFLIGHT_FINAL_MS,
  PreflightRunner,
  quotaProblem,
  renditionProblem,
  tokenProblem,
  variantProblem,
  type PreflightChecker,
} from './preflight';
import type { PreflightProblem } from '../alerts/alerts';
import { FakeClock } from './testing/harness';
import { MemoryPublishingStore, newTarget } from './testing/memory.store';
import { RecordingPublishAdapter } from './testing/recording.adapter';

const DUE = new Date('2027-01-15T09:00:00Z');

describe('AR-2.11 the four preflight checks', () => {
  const ok = { disabled: false, deleted: false, refreshNeeded: false, inBetweenSteps: false, health: 'connected', refreshable: true, expiresAt: null };

  it('AR-2.11 token valid: a healthy connection passes', () => {
    expect(tokenProblem('Instagram', ok, DUE)).toBeNull();
  });

  it.each([
    [{ ...ok, disabled: true }, /turned off/],
    [{ ...ok, deleted: true }, /disconnected/],
    [{ ...ok, refreshNeeded: true }, /renewed/],
    [{ ...ok, health: 'broken' }, /renewed/],
    [{ ...ok, refreshable: false, expiresAt: new Date('2027-01-15T08:00:00Z') }, /expires before/],
  ])('AR-2.11 token problem %#', (facts, re) => {
    expect(tokenProblem('LinkedIn', facts, DUE)?.reason).toMatch(re);
  });

  it('AR-2.11 rendition reachable: an unreachable file fails, no files pass', () => {
    expect(renditionProblem('TikTok', [])).toBeNull();
    expect(renditionProblem('TikTok', [{ url: 'https://media.example/a.mp4', ok: true }])).toBeNull();
    expect(renditionProblem('TikTok', [{ url: 'https://media.example/a.mp4', ok: false, status: 404 }])?.check).toBe('rendition');
  });

  it('AR-2.11 quota available: a used-up limit fails', () => {
    const limits = [{ id: 'content_publishing_limit', limit: 50, windowSec: 86_400 }];
    expect(quotaProblem('Instagram', limits, { content_publishing_limit: 49 })).toBeNull();
    expect(quotaProblem('Instagram', limits, { content_publishing_limit: 50 })?.reason).toMatch(/50/);
    // D-023: an uncounted limit is not a pass
    expect(quotaProblem('Instagram', limits, {})?.reason).toMatch(/could not count/);
  });

  it('AR-2.11 variant valid against the current profile', () => {
    expect(variantProblem('X', { enabled: true, variantProfileVersion: 3, currentProfileVersion: 3, validation: { ok: true, issues: [] } })).toBeNull();
    expect(variantProblem('X', { enabled: true, variantProfileVersion: 2, currentProfileVersion: 3, validation: { ok: true, issues: [] } })?.reason).toMatch(/rules changed/);
    expect(
      variantProblem('X', { enabled: true, variantProfileVersion: 3, currentProfileVersion: 3, validation: { ok: false, issues: [{ severity: 'block', message: 'Too long.' }] } })?.reason,
    ).toMatch(/Too long/);
    // D-160: a version scheduled before `ok` was stored is judged by its issues, not alarmed about
    const before = (issues: { severity: string; message: string }[]) =>
      variantProblem('X', { enabled: true, variantProfileVersion: 3, currentProfileVersion: 3, validation: { issues } });
    expect(before([])).toBeNull();
    expect(before([{ severity: 'warn', message: 'Long.' }])).toBeNull();
    expect(before([{ severity: 'block', message: 'Too long.' }])?.reason).toMatch(/Too long/);
    // D-023: a stored result with no list of issues was never a check
    expect(variantProblem('X', { enabled: true, variantProfileVersion: 3, currentProfileVersion: 3, validation: {} as never })?.reason).toMatch(/not been checked/);
    // D-023: never validated is not valid
    expect(variantProblem('X', { enabled: true, variantProfileVersion: 3, currentProfileVersion: 3, validation: null })).not.toBeNull();
    expect(variantProblem('X', { enabled: false, variantProfileVersion: 3, currentProfileVersion: 3, validation: { ok: true, issues: [] } })).not.toBeNull();
  });
});

describe('D-171 a hint before the time names something a person can do', () => {
  it('D-171 never "open the post", "retry" or "switch it on": a stored post can be cancelled and written again', () => {
    const blocked = { enabled: true, variantProfileVersion: 3, currentProfileVersion: 3 };
    const hints = [
      tokenProblem('Bluesky', { disabled: false, deleted: true, refreshNeeded: false, inBetweenSteps: false, health: null, refreshable: true, expiresAt: null }, DUE),
      renditionProblem('Bluesky', [{ url: 'https://media.example/a.mp4', ok: false }]),
      quotaProblem('Bluesky', [{ id: 'l', limit: 1, windowSec: 86_400 }], { l: 1 }),
      variantProblem('Bluesky', { ...blocked, enabled: false, validation: { ok: true, issues: [] } }),
      variantProblem('Bluesky', { ...blocked, variantProfileVersion: 2, validation: { ok: true, issues: [] } }),
      variantProblem('Bluesky', { ...blocked, validation: null }),
      variantProblem('Bluesky', { ...blocked, validation: { ok: false, issues: [{ severity: 'block', message: 'Too long.' }] } }),
    ].map((p) => p!.userHint);
    for (const hint of hints) {
      expect(hint).not.toMatch(/open the post|retry|switch it on|rebuild|reschedule/i);
      expect(hint).toContain('Schedule');
    }
  });
});

describe('AR-2.11 preflight runs 24 h and 15 min before the scheduled time', () => {
  let store: MemoryPublishingStore;
  let clock: FakeClock;
  let problems: PreflightProblem[];
  let runner: PreflightRunner;
  const checker: PreflightChecker = { check: async () => problems };

  beforeEach(() => {
    store = new MemoryPublishingStore();
    clock = new FakeClock(new Date(DUE.getTime() - PREFLIGHT_DAY_MS - 3600_000));
    problems = [];
    runner = new PreflightRunner({
      store,
      checker,
      adapters: new AdapterRegistry([new RecordingPublishAdapter()]),
      clock: clock.get,
      baseUrl: 'https://beeverywhere.org',
    });
    store.add(newTarget({ id: 't1', dueAt: DUE }));
  });

  it('AR-2.11 nothing runs more than 24 h ahead', async () => {
    await runner.tick();
    expect(store.targets.get('t1')!.preflightDayAt).toBeNull();
  });

  it('AR-2.11 a passing check at 24 h stays scheduled, a passing check at 15 min moves to preflight_passed', async () => {
    clock.set(new Date(DUE.getTime() - PREFLIGHT_DAY_MS + 60_000).toISOString());
    await runner.tick();
    expect(store.targets.get('t1')!).toMatchObject({ state: 'scheduled' });
    expect(store.targets.get('t1')!.preflightDayAt).not.toBeNull();
    clock.set(new Date(DUE.getTime() - PREFLIGHT_FINAL_MS + 60_000).toISOString());
    await runner.tick();
    expect(store.targets.get('t1')!.state).toBe('preflight_passed');
    expect(store.alerts).toHaveLength(0);
  });

  it.each(['token', 'rendition', 'quota', 'variant'] as const)('AR-2.11 a failing %s check alerts before publish time, at both stages', async (check) => {
    problems = [{ check, reason: `The ${check} check failed.`, userHint: 'Fix it.' }];
    clock.set(new Date(DUE.getTime() - PREFLIGHT_DAY_MS + 60_000).toISOString());
    await runner.tick();
    await runner.tick(); // a second tick does not repeat the alert
    clock.set(new Date(DUE.getTime() - PREFLIGHT_FINAL_MS + 60_000).toISOString());
    await runner.tick();
    const emails = store.alerts.filter((a) => a.channel === 'email');
    expect(emails).toHaveLength(2);
    expect(emails.every((a) => a.kind === 'preflight_failed' && a.payload.problems![0].check === check)).toBe(true);
    // raised by the 24 h and the 15 min runs, both before the post's time (the clock never reached DUE)
    expect(emails.map((a) => a.dedupeKey.split(':')[2])).toEqual(['day', 'final']);
    expect(clock.now.getTime()).toBeLessThan(DUE.getTime());
    // the target stays scheduled so a fix in time still lets it go out
    expect(store.targets.get('t1')!.state).toBe('scheduled');
  });

  it('AR-2.11 a target scheduled 10 minutes ahead gets one final preflight, not two', async () => {
    store.add(newTarget({ id: 't2', dueAt: new Date(clock.now.getTime() + 10 * 60_000) }));
    problems = [{ check: 'quota', reason: 'Used up.', userHint: 'Reschedule.' }];
    await runner.tick();
    expect(store.alerts.filter((a) => a.targetId === 't2' && a.channel === 'email')).toHaveLength(1);
  });

  it.each([
    ['the words', { approvedContentHash: 'new' }],
    ['the time', { dueAt: new Date(DUE.getTime() + 60_000) }],
  ])('D-226 %s of a post change during its check: the old result is not written, and the new version gets its own check and warning', async (_, change) => {
    Object.assign(store.targets.get('t1')!, { approvedContentHash: 'old' });
    const results: PreflightProblem[][] = [[], [{ check: 'token', reason: 'Lost.', userHint: 'Reconnect.' }]];
    let first = true;
    runner = new PreflightRunner({
      store,
      checker: {
        check: async () => {
          if (first) Object.assign(store.targets.get('t1')!, change);
          first = false;
          return results.shift() ?? [];
        },
      },
      adapters: new AdapterRegistry([new RecordingPublishAdapter()]),
      clock: clock.get,
      baseUrl: 'https://beeverywhere.org',
    });
    clock.set(new Date(DUE.getTime() - PREFLIGHT_FINAL_MS + 90_000).toISOString());
    store.targets.get('t1')!.preflightDayAt = clock.now;
    await runner.tick();
    expect(store.targets.get('t1')!).toMatchObject({ state: 'scheduled', preflightFinalAt: null });
    await runner.tick();
    expect(store.alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
    expect(store.targets.get('t1')!.preflightFinalAt).not.toBeNull();
  });

  it('D-226 a warning about the old words is not sent, and does not keep back the one about the new words', async () => {
    Object.assign(store.targets.get('t1')!, { approvedContentHash: 'old' });
    clock.set(new Date(DUE.getTime() - PREFLIGHT_DAY_MS + 60_000).toISOString());
    problems = [{ check: 'token', reason: 'Lost.', userHint: 'Reconnect.' }];
    await runner.tick();
    Object.assign(store.targets.get('t1')!, { approvedContentHash: 'new', preflightDayAt: null });
    await runner.tick();
    expect(store.alerts.filter((a) => a.channel === 'email')).toHaveLength(2);
  });

  it('D-023 a checker that throws counts as a failed check, not a pass', async () => {
    runner = new PreflightRunner({
      store,
      checker: { check: async () => Promise.reject(new Error('db down')) },
      adapters: new AdapterRegistry([]),
      clock: clock.get,
      baseUrl: 'https://beeverywhere.org',
    });
    clock.set(new Date(DUE.getTime() - PREFLIGHT_FINAL_MS + 60_000).toISOString());
    await runner.tick();
    expect(store.targets.get('t1')!.state).toBe('scheduled');
    expect(store.alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
  });
});
