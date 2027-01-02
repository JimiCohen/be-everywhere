import type { AlertInput } from '../alerts/alerts';
import type { RawResponse } from './errors';
import type { TargetState } from './states';

/**
 * What the publishing engine needs from Postgres (AR-2.1). The Prisma
 * repository implements it; `store.contract.ts` is the shared test suite every
 * implementation must pass. Every write is conditional on the state the caller
 * expects, so two workers can never both win.
 */

export interface TargetRecord {
  id: string;
  organizationId: string;
  postId: string;
  integrationId: string;
  /** Postiz provider identifier of the integration */
  platform: string;
  occurrenceKey: string;
  idempotencyKey: string;
  state: TargetState;
  timeZone: string | null;
  localTime: string | null;
  dueAt: Date | null;
  /** earliest time of the next automatic attempt after a transient error */
  retryAt: Date | null;
  /** when the owner last asked for a retry; the late limit counts from it (D-164) */
  retryRequestedAt: Date | null;
  leaseExpiresAt: Date | null;
  claimedBy: string | null;
  claimedAt: Date | null;
  /** set, under the current claim, just before the platform call */
  callStartedAt: Date | null;
  attemptCount: number;
  externalId: string | null;
  permalink: string | null;
  publishedAt: Date | null;
  verifiedAt: Date | null;
  preflightDayAt: Date | null;
  preflightFinalAt: Date | null;
  /** null: no approval step; otherwise only 'approved' may publish (AR-5.2) */
  approvalStatus: string | null;
  /** AR-5.3: hash of the content the owner approved; null when there is no approval step */
  approvedContentHash: string | null;
  /** the owner can turn one platform version off */
  variantEnabled: boolean;
}

export type AttemptOutcome = 'published' | 'processing' | 'transient' | 'permanent' | 'unknown' | 'no_adapter' | 'refused' | 'lookup' | 'verify';

/** Outcomes after which the post may already be on the platform. */
export const MAY_BE_LIVE: readonly AttemptOutcome[] = ['unknown', 'published', 'processing'];

export interface AttemptRecord {
  id: string;
  targetId: string;
  claimId: string | null;
  startedAt: Date;
  callStartedAt: Date | null;
  finishedAt: Date | null;
  outcome: AttemptOutcome | null;
}

export interface AttemptResult {
  attemptId: string;
  outcome: AttemptOutcome;
  raw?: RawResponse;
  reason?: string;
  userHint?: string;
  retryable?: boolean;
}

export type TargetPatch = Partial<
  Pick<
    TargetRecord,
    | 'dueAt'
    | 'timeZone'
    | 'localTime'
    | 'retryAt'
    | 'retryRequestedAt'
    | 'externalId'
    | 'permalink'
    | 'publishedAt'
    | 'verifiedAt'
    | 'preflightDayAt'
    | 'preflightFinalAt'
    | 'attemptCount'
  >
>;

/** What a check before a post looked at: a changed post is another version and gets its own check. */
export type CheckedVersion = Pick<TargetRecord, 'dueAt' | 'approvedContentHash'>;

export interface TransitionInput {
  targetId: string;
  /** AR-0.1: user-driven changes are scoped to the caller's organization */
  organizationId?: string;
  from: TargetState;
  to: TargetState;
  /** "reconciler", "worker:<id>", "user:<id>", "preflight" */
  actor: string;
  note?: string;
  /** when set, the write only happens while this claim still holds the target */
  claimId?: string;
  /** when true, the write only happens if the current claim never started its platform call */
  requireCallNotStarted?: boolean;
  /** when set, the write only happens while the post is still the version that was checked (D-226) */
  checked?: CheckedVersion;
  /** raw platform response logged with the transition (AR-2.7) */
  raw?: RawResponse;
  /** finishes this attempt in the same transaction */
  attempt?: AttemptResult;
  patch?: TargetPatch;
  /** clear claimedBy, lease and callStartedAt */
  releaseClaim?: boolean;
  /** written in the same transaction (outbox) */
  alerts?: AlertInput[];
}

export interface PublishingStore {
  get(targetId: string, organizationId?: string): Promise<TargetRecord | null>;
  /** claimable and due: state scheduled or preflight_passed, (retryAt ?? dueAt) <= now */
  listDispatchable(now: Date, limit: number): Promise<TargetRecord[]>;
  /** state publishing with leaseExpiresAt < now */
  listExpiredLeases(now: Date, limit: number): Promise<TargetRecord[]>;
  /** state published or processing */
  listAwaitingVerification(limit: number): Promise<TargetRecord[]>;
  /** claimable, dueAt within `horizonMs`, and the given preflight stage not run */
  listPreflightDue(now: Date, horizonMs: number, stage: 'day' | 'final', limit: number): Promise<TargetRecord[]>;
  /** targets of an integration still waiting to go out, for slot finding */
  listUpcomingDueAts(integrationId: string, from: Date): Promise<Date[]>;
  /**
   * Atomically: claimable and due -> publishing, claimedBy = claimId, lease set,
   * attemptCount + 1, an attempt row and a transition row created. Null if
   * someone else holds it or it is not due.
   */
  claim(targetId: string, claimId: string, now: Date, leaseUntil: Date, actor: string): Promise<{ target: TargetRecord; attemptId: string } | null>;
  /**
   * Atomically: only while `claimId` holds an unexpired lease and no call has
   * started, set callStartedAt on the target and the attempt. False means the
   * claim was lost and the caller must not call the platform.
   */
  markCallStarted(targetId: string, claimId: string, attemptId: string, now: Date): Promise<boolean>;
  /** Conditional state change with its transition log row, attempt result and alerts. False if the condition did not hold. */
  transition(input: TransitionInput): Promise<boolean>;
  /** Record an attempt result that arrived after its claim was superseded (the transition log still gets a note). */
  finishAttempt(result: AttemptResult): Promise<void>;
  lastAttempt(targetId: string): Promise<AttemptRecord | null>;
  /** The last attempt whose platform call started. Attempts stopped before any call say nothing about the platform (AR-2.13). */
  lastPlatformAttempt(targetId: string): Promise<AttemptRecord | null>;
  /** Does another target of the channel already have this post, by its ID or its address on the platform? */
  heldByOther(target: { targetId: string; integrationId: string }, post: { externalId: string; permalink?: string }): Promise<boolean>;
  /** Write alerts outside a state change (connections), ignoring duplicates. */
  addAlerts(alerts: AlertInput[]): Promise<void>;
  /**
   * Mark a preflight stage as run without changing state, and write its alerts, in one go.
   * False, and nothing written, if the post is no longer the version that was checked.
   */
  markPreflight(target: CheckedVersion & { id: string }, stage: 'day' | 'final', at: Date, alerts?: AlertInput[]): Promise<boolean>;
}
