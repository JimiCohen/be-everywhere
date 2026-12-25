import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
/** View model of the PostOnce Failure centre (AR-2.8, AR-2.13, AR-2.14). Plain words; no em dashes. */

export interface FailureItem {
  id: string;
  state: 'failed' | 'needs_attention' | string;
  platform: string;
  platformName: string;
  account: { name: string; picture: string | null };
  caption: string;
  dueAt: string | null;
  localTime: string | null;
  timeZone: string | null;
  reason: string | null;
  userHint: string | null;
  httpStatus: number | null;
  /** the account has to be reconnected before a retry can work */
  reconnect: boolean;
  updatedAt: string;
}

export const FAILURE_ACTIONS = ['retry', 'reschedule', 'done', 'skip'] as const;
export type FailureAction = (typeof FAILURE_ACTIONS)[number];

/** Mirrors the server's allowed moves: only an unclear outcome can be marked as posted. Skip closes a post for good, so it comes last. */
export function actionsFor(item: FailureItem): FailureAction[] {
  if (item.state === 'needs_attention') return ['done', 'retry', 'reschedule', 'skip'];
  if (item.state === 'failed') return ['retry', 'reschedule', 'skip'];
  return [];
}

export const ACTION_LABELS: Record<FailureAction, string> = {
  retry: 'Retry now',
  reschedule: 'Move to the next open slot',
  done: 'It is posted',
  skip: 'Skip this post',
};

/** Asked before a skip, which cannot be undone. A post that needs a check may already be live, so it is never called "not going out". */
export function skipConfirm(item: FailureItem) {
  const message =
    item.state === 'needs_attention'
      ? `Skipping takes this post off this list and cannot be undone. If it is already on ${item.platformName}, skipping does not remove it there, so check ${item.platformName} before you write it again.`
      : 'This post will not go out, and that cannot be undone. To post it after all, write it again in Schedule.';
  return { message, yes: 'Yes, skip it', no: 'No, keep it' };
}

/** Said after a retry: the list is empty then, and a second failure would otherwise look like success. */
export const RETRY_STARTED = `${BRAND.name} is trying again now. If the post does not go out, it comes back to this list.`;

/** Said once an action went through. A move names its new time instead, so it has no line here. */
export const ACTION_DONE: Record<Exclude<FailureAction, 'reschedule'>, string> = {
  retry: RETRY_STARTED,
  done: 'Marked as posted.',
  skip: `Skipped. ${BRAND.name} will not send this post.`,
};

/** The list reloads itself, so a post that fails again shows up without a reload. */
export const FAILURES_REFRESH_MS = 15_000;

/** Accounts are reconnected from the channel list on the Calendar page (the same place the alert emails link to). */
export function reconnectLink(item: FailureItem): { href: string; label: string } | null {
  return item.reconnect ? { href: '/launches', label: `Reconnect ${item.platformName} on the Calendar page` } : null;
}

export function describeFailure(item: FailureItem) {
  const unclear = item.state === 'needs_attention';
  return {
    title: unclear ? `${item.platformName} post needs a check` : `${item.platformName} post did not go out`,
    reason: item.reason ?? `${BRAND.name} has no reason from ${item.platformName}.`,
    hint: item.userHint ?? (unclear ? `Check your ${item.platformName} profile, then choose what to do.` : 'Retry, or move it to the next open slot.'),
    when: item.localTime ? `${item.localTime.replace('T', ' ')}${item.timeZone ? ` (${item.timeZone})` : ''}` : null,
  };
}

/** Alert links look like /postonce/failures?target=ID&action=retry. */
export function deepLink(params: URLSearchParams): { targetId: string | null; action: FailureAction | null } {
  const action = params.get('action');
  return {
    targetId: params.get('target') || null,
    action: (FAILURE_ACTIONS as readonly string[]).includes(action ?? '') ? (action as FailureAction) : null,
  };
}
