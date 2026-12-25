import { describe, expect, it } from 'vitest';
import { ACTION_DONE, ACTION_LABELS, FAILURE_ACTIONS, FAILURES_REFRESH_MS, RETRY_STARTED, actionsFor, deepLink, describeFailure, reconnectLink, skipConfirm, type FailureItem } from './failure-centre';

const item = (over: Partial<FailureItem> = {}): FailureItem => ({
  id: 'tgt_1',
  state: 'failed',
  platform: 'bluesky',
  platformName: 'Bluesky',
  account: { name: 'Shop', picture: null },
  caption: 'Hello',
  dueAt: '2027-01-15T10:00:00.000Z',
  localTime: '2027-01-15T10:00',
  timeZone: 'Europe/London',
  reason: 'Bluesky rejected the post (error 400).',
  userHint: 'Retry sends the same text again. To change the text, skip this post and write it again in Schedule.',
  httpStatus: 400,
  reconnect: false,
  updatedAt: '2027-01-15T10:01:00.000Z',
  ...over,
});

describe('AR-2.8 Failure centre offers one-tap fixes that the server allows', () => {
  it('AR-2.8 a failed post can be retried or moved to the next open slot', () => {
    expect(actionsFor(item({ state: 'failed' }))).toEqual(['retry', 'reschedule', 'skip']);
  });

  it('AR-2.13 a post that may already be live asks the owner to check first and can be marked as posted', () => {
    expect(actionsFor(item({ state: 'needs_attention' }))).toEqual(['done', 'retry', 'reschedule', 'skip']);
  });

  it('AR-2.8 describes the failure in plain words with the platform reason and the fix', () => {
    const d = describeFailure(item());
    expect(d.title).toBe('Bluesky post did not go out');
    expect(d.reason).toBe('Bluesky rejected the post (error 400).');
    expect(d.hint).toBe('Retry sends the same text again. To change the text, skip this post and write it again in Schedule.');
    expect(d.when).toBe('2027-01-15 10:00 (Europe/London)');
    expect(d.title + d.reason + d.hint).not.toMatch(/—/);
  });

  it('AR-2.13 needs_attention says the outcome is unclear', () => {
    expect(describeFailure(item({ state: 'needs_attention' })).title).toBe('Bluesky post needs a check');
  });

  it('AR-2.8 falls back to a plain reason when the server has none', () => {
    expect(describeFailure(item({ reason: null, userHint: null })).reason).toBe('Be Everywhere has no reason from Bluesky.');
  });
});

describe('AR-2.8 alert links open the Failure centre on one post and one action', () => {
  it('AR-2.8 reads target and action from the link', () => {
    expect(deepLink(new URLSearchParams('target=tgt_1&action=retry'))).toEqual({ targetId: 'tgt_1', action: 'retry' });
  });

  it('AR-2.8 ignores an unknown action instead of running it', () => {
    expect(deepLink(new URLSearchParams('target=tgt_1&action=delete'))).toEqual({ targetId: 'tgt_1', action: null });
    expect(deepLink(new URLSearchParams(''))).toEqual({ targetId: null, action: null });
  });
});

describe('D-163 the Failure centre names only what it can do, and shows the way to each', () => {
  it('AR-2.6 every post in the list can be skipped, last and never as the first choice', () => {
    for (const state of ['failed', 'needs_attention']) {
      const actions = actionsFor(item({ state }));
      expect(actions.at(-1)).toBe('skip');
      expect(actions[0]).not.toBe('skip');
    }
    expect(actionsFor(item({ state: 'scheduled' }))).toEqual([]);
    expect(ACTION_LABELS.skip).toBe('Skip this post');
    // every action has a label, so no button can show a code name
    for (const action of FAILURE_ACTIONS) expect(ACTION_LABELS[action]).toMatch(/^[A-Z]/);
  });

  it('AR-2.8 an alert link may ask for a skip, and still nothing the list does not know', () => {
    expect(deepLink(new URLSearchParams('target=tgt_1&action=skip'))).toEqual({ targetId: 'tgt_1', action: 'skip' });
    expect(deepLink(new URLSearchParams('target=tgt_1&action=delete')).action).toBeNull();
  });

  it('AR-3.4 a post that failed because the account must be reconnected links to where that is done', () => {
    expect(reconnectLink(item({ reconnect: true }))).toEqual({ href: '/launches', label: 'Reconnect Bluesky on the Calendar page' });
    expect(reconnectLink(item({ reconnect: false }))).toBeNull();
  });

  it('AR-2.8 after a retry the person is told the post comes back if it fails again, and the list keeps itself current', () => {
    expect(RETRY_STARTED).toBe('Be Everywhere is trying again now. If the post does not go out, it comes back to this list.');
    // the every-minute check is the slowest step between a retry and its result
    expect(FAILURES_REFRESH_MS).toBeGreaterThan(0);
    expect(FAILURES_REFRESH_MS).toBeLessThanOrEqual(30_000);
  });
});

describe('D-163 Skip never suggests writing a post again while it may already be live', () => {
  it('AR-2.6 a post that did not go out: the question says it will not go out and cannot be undone', () => {
    const q = skipConfirm(item({ state: 'failed' }));
    expect(q.message).toBe('This post will not go out, and that cannot be undone. To post it after all, write it again in Schedule.');
    expect(q).toMatchObject({ yes: 'Yes, skip it', no: 'No, keep it' });
  });

  it('AR-2.13 a post that needs a check may already be live: the question says so, and says to look before writing it again', () => {
    const q = skipConfirm(item({ state: 'needs_attention' }));
    expect(q.message).toBe(
      'Skipping takes this post off this list and cannot be undone. If it is already on Bluesky, skipping does not remove it there, so check Bluesky before you write it again.',
    );
    expect(q.message).not.toMatch(/will not go out/);
  });

  it('AR-2.13 what is said after a skip holds in both cases', () => {
    expect(ACTION_DONE.skip).toBe('Skipped. Be Everywhere will not send this post.');
    expect(ACTION_DONE.retry).toBe(RETRY_STARTED);
    expect(ACTION_DONE.done).toBe('Marked as posted.');
  });
});
