import type { AlertChannel, AlertPayload } from './alerts';

/**
 * Sends the alert outbox (AR-2.8). Each row is one channel: email, web push or
 * in-app. A row is marked sent only when the channel accepted it; a channel
 * that cannot deliver at all (no email provider, no subscribed device) is
 * marked skipped with the reason, never as sent. Failures retry on later ticks.
 */

export const MAX_SEND_ATTEMPTS = 5;

export interface PendingAlert {
  id: string;
  organizationId: string;
  channel: AlertChannel | string;
  kind: string;
  payload: AlertPayload;
  sendAttempts: number;
}

export interface AlertOutbox {
  /** not sent, not skipped, fewer than MAX_SEND_ATTEMPTS tries */
  listPending(limit: number): Promise<PendingAlert[]>;
  markSent(id: string, at: Date): Promise<void>;
  markSkipped(id: string, reason: string): Promise<void>;
  markError(id: string, error: string): Promise<void>;
}

export interface PushMessage {
  title: string;
  body: string;
  /** where a tap goes: the first action */
  url: string;
  tag: string;
}

export interface AlertSenders {
  email(organizationId: string, subject: string, html: string): Promise<{ sent: true } | { sent: false; reason: string }>;
  push(organizationId: string, message: PushMessage): Promise<{ sent: number; reason?: string }>;
  inApp(organizationId: string, text: string): Promise<void>;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function renderAlertEmail(p: AlertPayload): string {
  const actions = p.actions
    .map((a) => `<p><a href="${escapeHtml(a.url)}">${escapeHtml(a.label)}</a></p>`)
    .join('\n');
  const problems = p.problems?.length
    ? `<ul>${p.problems.map((x) => `<li>${escapeHtml(x.reason)} ${escapeHtml(x.userHint)}</li>`).join('')}</ul>`
    : '';
  return [
    `<h2>${escapeHtml(p.title)}</h2>`,
    `<p>${escapeHtml(p.reason)}</p>`,
    p.userHint ? `<p>${escapeHtml(p.userHint)}</p>` : '',
    problems,
    actions,
  ]
    .filter(Boolean)
    .join('\n');
}

export function pushMessage(p: AlertPayload, tag: string): PushMessage {
  return { title: p.title, body: p.reason, url: p.actions[0]?.url ?? '', tag };
}

export function inAppText(p: AlertPayload): string {
  return `${p.title}. ${p.reason}${p.userHint ? ` ${p.userHint}` : ''}`;
}

export class AlertDispatcher {
  constructor(private readonly deps: { outbox: AlertOutbox; senders: AlertSenders; clock?: () => Date }) {}

  async tick(limit = 100) {
    const { outbox, senders } = this.deps;
    const now = () => (this.deps.clock ?? (() => new Date()))();
    const result = { sent: 0, skipped: 0, failed: 0 };

    for (const a of await outbox.listPending(limit)) {
      try {
        if (a.channel === 'email') {
          const r = await senders.email(a.organizationId, a.payload.title, renderAlertEmail(a.payload));
          // `in` narrows without strictNullChecks too (the backend build has it off)
          if ('reason' in r) {
            await outbox.markSkipped(a.id, r.reason);
            result.skipped++;
            continue;
          }
        } else if (a.channel === 'push') {
          const r = await senders.push(a.organizationId, pushMessage(a.payload, a.id));
          if (r.sent === 0) {
            await outbox.markSkipped(a.id, r.reason ?? 'No device received the alert.');
            result.skipped++;
            continue;
          }
        } else if (a.channel === 'in_app') {
          await senders.inApp(a.organizationId, inAppText(a.payload));
        } else {
          await outbox.markSkipped(a.id, `Unknown alert channel "${a.channel}".`);
          result.skipped++;
          continue;
        }
        await outbox.markSent(a.id, now());
        result.sent++;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const tries = a.sendAttempts + 1;
        await outbox.markError(a.id, message);
        // the last try: close it with a reason so it is visible, not just a counter in a row
        if (tries >= MAX_SEND_ATTEMPTS) await outbox.markSkipped(a.id, `Gave up after ${MAX_SEND_ATTEMPTS} tries. Last error: ${message}`.slice(0, 500));
        result.failed++;
      }
    }
    return result;
  }
}
