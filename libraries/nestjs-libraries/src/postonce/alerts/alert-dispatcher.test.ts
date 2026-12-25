import { describe, expect, it } from 'vitest';
import { failureAlerts } from './alerts';
import { AlertDispatcher, MAX_SEND_ATTEMPTS, pushMessage, renderAlertEmail, type AlertOutbox, type AlertSenders, type PendingAlert } from './alert-dispatcher';

const base = 'https://beeverywhere.org';

function outboxWith(alerts: PendingAlert[]) {
  const state = new Map(alerts.map((a) => [a.id, { ...a, sentAt: null as Date | null, skippedReason: null as string | null, errors: [] as string[] }]));
  const outbox: AlertOutbox = {
    listPending: async () => [...state.values()].filter((a) => !a.sentAt && !a.skippedReason && a.sendAttempts < MAX_SEND_ATTEMPTS),
    markSent: async (id, at) => void (state.get(id)!.sentAt = at),
    markSkipped: async (id, reason) => void (state.get(id)!.skippedReason = reason),
    markError: async (id, error) => {
      const a = state.get(id)!;
      a.sendAttempts++;
      a.errors.push(error);
    },
  };
  return { outbox, state };
}

const pending = (): PendingAlert[] =>
  failureAlerts({
    target: { id: 'tgt_1', organizationId: 'org_1', integrationId: 'int_1' },
    platformName: 'Bluesky',
    reason: 'Bluesky rejected the post (error 400).',
    userHint: 'Open the post, fix what the platform rejected, then retry.',
    reconnect: false,
    baseUrl: base,
    eventKey: 'att_1',
  }).map((a, i) => ({ id: `a${i}`, organizationId: a.organizationId, channel: a.channel, kind: a.kind, payload: a.payload, sendAttempts: 0 }));

function senders() {
  const sent = { email: [] as { subject: string; html: string }[], push: [] as ReturnType<typeof pushMessage>[], inApp: [] as string[] };
  let pushDevices = 1;
  const s: AlertSenders = {
    email: async (_org, subject, html) => {
      sent.email.push({ subject, html });
      return { sent: true };
    },
    inApp: async (_org, text) => {
      sent.inApp.push(text);
    },
    push: async (_org, msg) => {
      if (!pushDevices) return { sent: 0, reason: 'No phone or browser has turned on PostOnce alerts yet.' };
      sent.push.push(msg);
      return { sent: pushDevices };
    },
  };
  return { s, sent, setDevices: (n: number) => (pushDevices = n) };
}

describe('AR-2.8 the alert dispatcher sends every channel', () => {
  it('AR-2.8 one email job and one push job, each with the retry URL', async () => {
    const { outbox, state } = outboxWith(pending());
    const { s, sent } = senders();
    await new AlertDispatcher({ outbox, senders: s }).tick();
    expect(sent.email).toHaveLength(1);
    expect(sent.push).toHaveLength(1);
    expect(sent.inApp).toHaveLength(1);
    expect(sent.email[0].html).toContain(`${base}/postonce/failures?target=tgt_1&amp;action=retry`);
    expect(sent.push[0].url).toBe(`${base}/postonce/failures?target=tgt_1&action=retry`);
    expect([...state.values()].every((a) => a.sentAt)).toBe(true);
  });

  it('AR-2.8 a push with no subscribed device is marked skipped with the reason, never as sent', async () => {
    const { outbox, state } = outboxWith(pending());
    const { s, setDevices } = senders();
    setDevices(0);
    await new AlertDispatcher({ outbox, senders: s }).tick();
    const push = [...state.values()].find((a) => a.channel === 'push')!;
    expect(push.sentAt).toBeNull();
    expect(push.skippedReason).toMatch(/turned on/);
  });

  it('AR-2.8 a failing channel is retried on later ticks and does not block the others', async () => {
    const { outbox, state } = outboxWith(pending());
    const { s, sent } = senders();
    let fail = 2;
    const email = s.email;
    s.email = async (...args) => {
      if (fail-- > 0) throw new Error('provider down');
      return email(...args);
    };
    const d = new AlertDispatcher({ outbox, senders: s });
    await d.tick();
    expect(sent.push).toHaveLength(1);
    await d.tick();
    await d.tick();
    expect(sent.email).toHaveLength(1);
    expect([...state.values()].find((a) => a.channel === 'email')!.errors).toHaveLength(2);
  });

  it('AR-2.8 email html escapes owner and platform text', () => {
    const html = renderAlertEmail({ title: 'x', reason: '<script>alert(1)</script>', actions: [{ kind: 'retry', label: 'Retry now', url: 'https://a.b/?x=1&y=2' }] });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('https://a.b/?x=1&amp;y=2');
  });

  it('owner-facing alert text has no em dashes', () => {
    const html = renderAlertEmail(pending()[0].payload);
    expect(html).not.toContain('—');
  });
});

describe('AR-2.8 an alert that keeps failing is closed with a reason, never left silent', () => {
  it(`AR-2.8 after ${MAX_SEND_ATTEMPTS} failed sends the alert is marked as given up with the last error`, async () => {
    const { outbox, state } = outboxWith(pending().filter((a) => a.channel === 'email'));
    const { s } = senders();
    s.email = async () => {
      throw new Error('SMTP down');
    };
    const d = new AlertDispatcher({ outbox, senders: s });
    for (let i = 0; i < MAX_SEND_ATTEMPTS + 2; i++) await d.tick();
    const a = state.get('a0')!;
    expect(a.sendAttempts).toBe(MAX_SEND_ATTEMPTS);
    expect(a.skippedReason).toBe(`Gave up after ${MAX_SEND_ATTEMPTS} tries. Last error: SMTP down`);
  });
});
