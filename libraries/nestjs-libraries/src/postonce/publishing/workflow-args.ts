/**
 * Arguments and results of every PostOnce Temporal workflow and activity
 * (AR-8.7). IDs and plain values only: no token, no Integration row. These
 * shapes are frozen once on main; a change means a new activity and a new
 * workflow version (upstream rule).
 */

export interface PostOncePublishWorkflowArgs {
  targetId: string;
  organizationId: string;
  /** provider task queue, so per-platform concurrency caps apply */
  taskQueue: string;
}

export interface PostOnceTargetActivityArgs {
  targetId: string;
}

export interface PostOnceDispatchItem {
  targetId: string;
  organizationId: string;
  taskQueue: string;
}

export interface PostOnceReconcileActivityResult {
  dispatch: PostOnceDispatchItem[];
  recovered: number;
  errors: number;
}

export interface PostOncePublishActivityResult {
  status: string;
}

export interface PostOnceTickResult {
  [counter: string]: number;
}

/** Postiz runs one activity worker per provider family ("linkedin-page" uses the "linkedin" queue). */
export function taskQueueFor(platform: string): string {
  return platform.split('-')[0];
}

/** Publish activities time out before the claim lease ends, so a timed-out call is always recovered by the lease rules. */
export const PUBLISH_ACTIVITY_TIMEOUT = '9 minutes';
