import { describe, expect, it } from 'vitest';
import { ALERT_CHANNELS, connectionAlerts, failureAlerts, isPushServiceEndpoint, nextOpenSlot, preflightAlerts } from './alerts';

const target = { id: 'tgt_1', organizationId: 'org_1', integrationId: 'int_1' };
const base = 'https://beeverywhere.org';

describe('AR-2.8 every failure alerts by email, push and in-app with a retry link', () => {
  const alerts = failureAlerts({
    target,
    platformName: 'Bluesky',
    reason: 'Bluesky rejected the post (error 400).',
    userHint: 'Open the post, fix what the platform rejected, then retry.',
    reconnect: false,
    baseUrl: base,
    eventKey: 'att_9',
  });

  it('AR-2.8 one alert per channel: email, push and in-app', () => {
    expect(alerts.map((a) => a.channel).sort()).toEqual([...ALERT_CHANNELS].sort());
    expect(alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
    expect(alerts.filter((a) => a.channel === 'push')).toHaveLength(1);
  });

  it('AR-2.8 each carries the reason and a retry URL', () => {
    for (const a of alerts) {
      expect(a.payload.reason).toContain('Bluesky');
      const retry = a.payload.actions.find((x) => x.kind === 'retry');
      expect(retry?.url).toBe(`${base}/postonce/failures?target=tgt_1&action=retry`);
    }
  });

  it('AR-2.14 each also offers "reschedule to the next open slot"', () => {
    for (const a of alerts) {
      const r = a.payload.actions.find((x) => x.kind === 'reschedule');
      expect(r?.label).toBe('Reschedule to the next open slot');
      expect(r?.url).toBe(`${base}/postonce/failures?target=tgt_1&action=reschedule`);
    }
  });

  it('AR-2.8 alerts are idempotent per event and channel', () => {
    expect(new Set(alerts.map((a) => a.dedupeKey)).size).toBe(3);
    expect(alerts[0].dedupeKey).toContain('att_9');
  });

  it('AR-3.8 an auth failure adds a reconnect action', () => {
    const a = failureAlerts({ target, platformName: 'X', reason: 'r', userHint: 'h', reconnect: true, baseUrl: base, eventKey: 'e' });
    expect(a[0].payload.actions.map((x) => x.kind)).toEqual(['retry', 'reschedule', 'reconnect']);
    expect(a[0].payload.actions[2].url).toBe(`${base}/launches`);
  });

  it('owner-facing text has no em dashes', () => {
    expect(JSON.stringify(alerts)).not.toContain('—');
  });
});

describe('AR-2.11 preflight alerts', () => {
  it('AR-2.11 one alert set per preflight stage with every failed check listed', () => {
    const a = preflightAlerts({
      target,
      platformName: 'Instagram',
      stage: 'day',
      dueAt: new Date('2027-01-15T14:00:00Z'),
      problems: [
        { check: 'token', reason: 'The Instagram connection has expired.', userHint: 'Reconnect.' },
        { check: 'quota', reason: 'The daily limit is used up.', userHint: 'Reschedule.' },
      ],
      baseUrl: base,
    });
    expect(a).toHaveLength(3);
    expect(a[0].kind).toBe('preflight_failed');
    expect(a[0].payload.problems).toHaveLength(2);
    expect(a[0].dedupeKey).toBe('preflight:tgt_1:day:2027-01-15T14:00:00.000Z:email');
  });

  it('D-171 a post that is still waiting is not offered a retry: its alert leads to the list where it is, and to the account', () => {
    const alert = (check: 'token' | 'variant') =>
      preflightAlerts({ target, platformName: 'Bluesky', stage: 'day', dueAt: new Date('2027-01-15T14:00:00Z'), problems: [{ check, reason: 'r', userHint: 'h' }], baseUrl: base })[0];
    expect(alert('variant').payload.actions).toEqual([{ kind: 'open', label: 'See the post in Schedule', url: `${base}/postonce/schedule` }]);
    // what helps comes first: a push message opens the first one
    expect(alert('token').payload.actions).toEqual([
      { kind: 'reconnect', label: 'Reconnect the account', url: `${base}/launches` },
      { kind: 'open', label: 'See the post in Schedule', url: `${base}/postonce/schedule` },
    ]);
  });

  it('D-171 it says the post may not go out, because it is still sent at its time', () => {
    const [a] = preflightAlerts({ target, platformName: 'Bluesky', stage: 'final', dueAt: new Date('2027-01-15T14:00:00Z'), problems: [{ check: 'token', reason: 'r', userHint: 'h' }], baseUrl: base });
    expect(a.payload.title).toBe('Your Bluesky post in 15 minutes may not go out');
  });
});

describe('AR-3.3 and AR-3.4 connection alerts', () => {
  it('AR-3.4 a broken connection alerts on every channel with a reconnect link', () => {
    const a = connectionAlerts({
      organizationId: 'org_1',
      integrationId: 'int_1',
      platformName: 'LinkedIn',
      kind: 'connection_broken',
      reason: 'LinkedIn refused the stored login (error 401).',
      eventKey: '2027-01-01',
      baseUrl: base,
    });
    expect(a).toHaveLength(3);
    expect(a[0].payload.actions[0]).toMatchObject({ kind: 'reconnect', url: `${base}/launches` });
  });
});

describe('AR-2.14 next open slot', () => {
  // upstream stores posting times as minutes of the UTC day (D-051)
  const times = [{ time: 14 * 60 }, { time: 18 * 60 }, { time: 23 * 60 }];

  it('AR-2.14 picks the next posting time after now and shows it in the target time zone', () => {
    const now = new Date('2027-01-15T15:10:00Z'); // 10:10 in New York
    const s = nextOpenSlot({ postingTimes: times, timeZone: 'America/New_York', now, taken: [] });
    expect(s.dueAt.toISOString()).toBe('2027-01-15T18:00:00.000Z');
    expect(s.localTime).toBe('2027-01-15T13:00');
    expect(s.timeZone).toBe('America/New_York');
  });

  it('AR-2.14 skips slots already taken by another post on the same account', () => {
    const now = new Date('2027-01-15T15:10:00Z');
    const s = nextOpenSlot({
      postingTimes: times,
      timeZone: 'America/New_York',
      now,
      taken: [new Date('2027-01-15T18:00:00Z'), new Date('2027-01-15T23:00:00Z')],
    });
    expect(s.dueAt.toISOString()).toBe('2027-01-16T14:00:00.000Z');
    expect(s.localTime).toBe('2027-01-16T09:00');
  });

  it('AR-2.14 posting times keep their UTC meaning across a DST change (same as the upstream calendar)', () => {
    const s = nextOpenSlot({ postingTimes: [{ time: 14 * 60 }], timeZone: 'America/New_York', now: new Date('2027-03-15T00:00:00Z'), taken: [] });
    expect(s.dueAt.toISOString()).toBe('2027-03-15T14:00:00.000Z');
    expect(s.localTime).toBe('2027-03-15T10:00');
  });

  it('AR-2.14 with no posting times it falls back to the next full hour of the target clock', () => {
    const s = nextOpenSlot({ postingTimes: [], timeZone: 'Asia/Kolkata', now: new Date('2027-01-15T10:20:00Z'), taken: [] });
    expect(s.localTime).toBe('2027-01-15T16:00');
    expect(s.dueAt.toISOString()).toBe('2027-01-15T10:30:00.000Z');
  });
});

describe('AR-2.8 push subscriptions only reach browser push services (no server-side request to arbitrary URLs)', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])('AR-2.8 accepts %s', (url) => expect(isPushServiceEndpoint(url)).toBe(true));

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/push',
    'https://fcm.googleapis.com.evil.example/x',
    'https://evilpush.apple.com.example/x',
    'not a url',
  ])('AR-2.8 rejects %s', (url) => expect(isPushServiceEndpoint(url)).toBe(false));
});
