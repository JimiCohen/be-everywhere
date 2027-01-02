/**
 * Per-target state machine (AR-2.6). Mirrors the `PublishTargetState` Prisma
 * enum. Every state change goes through `assertTransition`; the repository
 * also makes each write conditional on the expected current state.
 */
export const TARGET_STATES = [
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
] as const;

export type TargetState = (typeof TARGET_STATES)[number];

export const ALLOWED_TRANSITIONS: Readonly<Record<TargetState, readonly TargetState[]>> = {
  draft: ['scheduled', 'manual_pending', 'skipped'],
  // back to draft = unscheduled by the owner
  scheduled: ['draft', 'preflight_passed', 'publishing', 'needs_attention', 'manual_pending', 'skipped'],
  // back to scheduled = edited or rescheduled after preflight
  preflight_passed: ['scheduled', 'publishing', 'needs_attention', 'manual_pending', 'skipped'],
  // back to scheduled = transient error with backoff, or a lease that expired before the platform call started
  publishing: ['scheduled', 'processing', 'published', 'failed', 'needs_attention'],
  processing: ['published', 'failed', 'needs_attention'],
  published: ['verified', 'needs_attention'],
  verified: [],
  // scheduled = retry or reschedule from the Failure centre
  failed: ['scheduled', 'manual_pending', 'skipped'],
  // published = a late result or a platform lookup found the post after all
  needs_attention: ['scheduled', 'published', 'failed', 'manual_pending', 'done_manually', 'skipped'],
  manual_pending: ['scheduled', 'done_manually', 'skipped'],
  done_manually: [],
  skipped: [],
};

export const TERMINAL_STATES: readonly TargetState[] = TARGET_STATES.filter(
  (s) => ALLOWED_TRANSITIONS[s].length === 0,
);

/** States the reconciler may claim from. */
export const CLAIMABLE_STATES: readonly TargetState[] = ['scheduled', 'preflight_passed'];

/** Being sent, or taken by the platform and not out yet. */
export const ON_ITS_WAY: readonly TargetState[] = ['publishing', 'processing'];

/** The post is at the platform. */
export const WENT_OUT: readonly TargetState[] = ['published', 'verified', 'done_manually'];

/** States the Failure centre lists. */
export const FAILURE_STATES: readonly TargetState[] = ['failed', 'needs_attention'];

export class IllegalTransitionError extends Error {
  constructor(
    public readonly from: TargetState,
    public readonly to: TargetState,
  ) {
    super(`Illegal publish target transition ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function canTransition(from: TargetState, to: TargetState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: TargetState, to: TargetState): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

/** Every state that may move to `to`. */
export function statesInto(to: TargetState): TargetState[] {
  return TARGET_STATES.filter((s) => canTransition(s, to));
}
