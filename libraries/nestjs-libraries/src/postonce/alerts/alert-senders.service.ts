import { Injectable } from '@nestjs/common';
import * as webpush from 'web-push';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import type { AlertSenders, PushMessage } from './alert-dispatcher';
import { AlertsRepository } from './alerts.repository';
import { isPushServiceEndpoint } from './alerts';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/** VAPID keys for web push. Without them push alerts are skipped with that reason, never reported as sent. */
export function vapidConfig(env: NodeJS.ProcessEnv = process.env) {
  const publicKey = env.POSTONCE_VAPID_PUBLIC_KEY;
  const privateKey = env.POSTONCE_VAPID_PRIVATE_KEY;
  const subject = env.POSTONCE_VAPID_SUBJECT;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

/** Email and in-app through upstream's NotificationService; web push through the `web-push` library. */
@Injectable()
export class AlertSendersService implements AlertSenders {
  constructor(
    private _notifications: NotificationService,
    private _alerts: AlertsRepository,
  ) {}

  async email(organizationId: string, subject: string, html: string) {
    if (!this._notifications.hasEmailProvider()) {
      return { sent: false as const, reason: 'No email provider is set up on this server.' };
    }
    // queued as one email job per member; honours each member's own "failure emails" setting
    await this._notifications.sendEmailsToOrg(organizationId, subject, html, 'fail');
    return { sent: true as const };
  }

  async inApp(organizationId: string, text: string) {
    await this._notifications.inAppNotification(organizationId, text, text, false);
  }

  async push(organizationId: string, message: PushMessage) {
    const vapid = vapidConfig();
    if (!vapid) return { sent: 0, reason: 'Phone alerts are not set up on this server yet (VAPID keys missing).' };
    const subs = await this._alerts.listPushSubscriptions(organizationId);
    if (!subs.length) return { sent: 0, reason: `No phone or browser has turned on ${BRAND.name} alerts yet.` };

    let sent = 0;
    let lastError: unknown;
    for (const s of subs) {
      // rows are checked on save; checked again so a bad row can never make the server call another host
      if (!isPushServiceEndpoint(s.endpoint)) {
        await this._alerts.deletePushSubscription(s.id);
        continue;
      }
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys as { p256dh: string; auth: string } }, JSON.stringify(message), {
          TTL: 24 * 3600,
          vapidDetails: vapid,
        });
        sent++;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        // the browser unsubscribed: forget the device
        if (status === 404 || status === 410) await this._alerts.deletePushSubscription(s.id);
        // keep only the status: the library's error carries the subscription endpoint
        else lastError = new Error(`Web push failed${status ? ` (status ${status})` : ''}.`);
      }
    }
    if (!sent && lastError) throw lastError;
    return sent ? { sent } : { sent: 0, reason: 'Every subscribed device has unsubscribed.' };
  }
}
