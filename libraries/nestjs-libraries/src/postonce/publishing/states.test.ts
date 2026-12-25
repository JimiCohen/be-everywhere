import { describe, expect, it } from 'vitest';
import {
  ALLOWED_TRANSITIONS,
  IllegalTransitionError,
  TARGET_STATES,
  TERMINAL_STATES,
  assertTransition,
  canTransition,
  type TargetState,
} from './states';

// The full table: every pair not listed here must throw.
const EXPECTED: Record<TargetState, TargetState[]> = {
  draft: ['scheduled', 'manual_pending', 'skipped'],
  scheduled: ['draft', 'preflight_passed', 'publishing', 'needs_attention', 'manual_pending', 'skipped'],
  preflight_passed: ['scheduled', 'publishing', 'needs_attention', 'manual_pending', 'skipped'],
  publishing: ['scheduled', 'processing', 'published', 'failed', 'needs_attention'],
  processing: ['published', 'failed', 'needs_attention'],
  published: ['verified', 'needs_attention'],
  verified: [],
  failed: ['scheduled', 'manual_pending', 'skipped'],
  needs_attention: ['scheduled', 'published', 'failed', 'manual_pending', 'done_manually', 'skipped'],
  manual_pending: ['scheduled', 'done_manually', 'skipped'],
  done_manually: [],
  skipped: [],
};

describe('AR-2.6 per-target state machine', () => {
  it('AR-2.6 has exactly the twelve states the requirement names', () => {
    expect([...TARGET_STATES].sort()).toEqual(
      [
        'draft',
        'scheduled',
        'preflight_passed',
        'publishing',
        'processing',
        'published',
        'verified',
        'failed',
        'needs_attention',
        'manual_pending',
        'done_manually',
        'skipped',
      ].sort(),
    );
  });

  it('AR-2.6 verified, done_manually and skipped are terminal', () => {
    expect([...TERMINAL_STATES].sort()).toEqual(['done_manually', 'skipped', 'verified']);
    for (const s of TERMINAL_STATES) expect(ALLOWED_TRANSITIONS[s]).toEqual([]);
  });

  it('AR-2.6 the transition table matches the reviewed table', () => {
    expect(ALLOWED_TRANSITIONS).toEqual(EXPECTED);
  });

  const pairs: [TargetState, TargetState, boolean][] = [];
  for (const from of TARGET_STATES) {
    for (const to of TARGET_STATES) pairs.push([from, to, EXPECTED[from].includes(to)]);
  }

  it.each(pairs)('AR-2.6 %s -> %s allowed=%s', (from, to, allowed) => {
    expect(canTransition(from, to)).toBe(allowed);
    if (allowed) expect(() => assertTransition(from, to)).not.toThrow();
    else expect(() => assertTransition(from, to)).toThrow(IllegalTransitionError);
  });

  it('AR-2.6 a self transition is illegal', () => {
    for (const s of TARGET_STATES) expect(canTransition(s, s)).toBe(false);
  });

  it('AR-2.6 the only way into publishing is a claim from scheduled or preflight_passed', () => {
    const into = TARGET_STATES.filter((s) => EXPECTED[s].includes('publishing'));
    expect(into.sort()).toEqual(['preflight_passed', 'scheduled']);
  });
});
