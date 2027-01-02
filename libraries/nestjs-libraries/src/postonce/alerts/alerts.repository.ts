import { Injectable } from '@nestjs/common';
import { workspaceRuns } from '../account/review-workspace';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import type { AlertPayload } from './alerts';
import { MAX_SEND_ATTEMPTS, type AlertOutbox, type PendingAlert } from './alert-dispatcher';

/** The alert outbox and web push subscriptions (AR-2.8). Scoped by organization (AR-0.1). */
@Injectable()
export class AlertsRepository implements AlertOutbox {
  constructor(
    private _alert: PrismaRepository<'postOnceAlert'>,
    private _push: PrismaRepository<'pushSubscription'>,
  ) {}

  async listPending(limit: number): Promise<PendingAlert[]> {
    const rows = await this._alert.model.postOnceAlert.findMany({
      where: { sentAt: null, skippedReason: null, sendAttempts: { lt: MAX_SEND_ATTEMPTS }, organization: workspaceRuns(process.env) },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: { id: true, organizationId: true, channel: true, kind: true, payload: true, sendAttempts: true },
    });
    return rows.map((r) => ({ ...r, payload: r.payload as unknown as AlertPayload }));
  }

  async markSent(id: string, at: Date) {
    await this._alert.model.postOnceAlert.update({ where: { id }, data: { sentAt: at, lastError: null }, select: { id: true } });
  }

  async markSkipped(id: string, reason: string) {
    await this._alert.model.postOnceAlert.update({ where: { id }, data: { skippedReason: reason }, select: { id: true } });
  }

  async markError(id: string, error: string) {
    await this._alert.model.postOnceAlert.update({
      where: { id },
      data: { sendAttempts: { increment: 1 }, lastError: error.slice(0, 500) },
      select: { id: true },
    });
  }

  listPushSubscriptions(organizationId: string) {
    return this._push.model.pushSubscription.findMany({ where: { organizationId }, select: { id: true, endpoint: true, keys: true } });
  }

  /** false when the endpoint is already registered to another user or workspace (it is never taken over). */
  async savePushSubscription(organizationId: string, userId: string, endpoint: string, keys: { p256dh: string; auth: string }) {
    const existing = await this._push.model.pushSubscription.findUnique({ where: { endpoint }, select: { id: true, organizationId: true, userId: true } });
    if (existing && (existing.organizationId !== organizationId || existing.userId !== userId)) return false;
    await this._push.model.pushSubscription.upsert({
      where: { endpoint },
      create: { organizationId, userId, endpoint, keys },
      update: { keys },
      select: { id: true },
    });
    return true;
  }

  async deletePushSubscription(id: string) {
    await this._push.model.pushSubscription.deleteMany({ where: { id } });
  }

  async deletePushSubscriptionByEndpoint(organizationId: string, userId: string, endpoint: string) {
    const r = await this._push.model.pushSubscription.deleteMany({ where: { organizationId, userId, endpoint } });
    return r.count > 0;
  }

  countPushSubscriptions(organizationId: string, userId: string) {
    return this._push.model.pushSubscription.count({ where: { organizationId, userId } });
  }
}
