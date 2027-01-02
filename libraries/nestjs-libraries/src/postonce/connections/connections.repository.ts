import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { workspaceRuns } from '../account/review-workspace';
import type { ConnectionFacts, HealthUpdate } from './token-plan';

/**
 * Connection health (AR-3.2 to AR-3.4). Reads integration facts without any
 * credential column; the refresh itself goes through upstream's
 * RefreshIntegrationService by ID.
 */
@Injectable()
export class ConnectionsRepository {
  constructor(
    private _integration: PrismaRepository<'integration'>,
    private _health: PrismaRepository<'connectionHealth'>,
  ) {}

  /** One connection by ID, or every live social connection. */
  async listConnections(integrationId?: string): Promise<ConnectionFacts[]> {
    const rows = await this._integration.model.integration.findMany({
      where: { ...(integrationId ? { id: integrationId } : {}), deletedAt: null, disabled: false, type: 'social', inBetweenSteps: false, organization: workspaceRuns(process.env) },
      select: {
        id: true,
        organizationId: true,
        providerIdentifier: true,
        name: true,
        tokenExpiration: true,
        refreshNeeded: true,
        updatedAt: true,
        poHealth: { select: { state: true, lastRefreshedAt: true, lastCheckedAt: true } },
      },
    });
    return rows.map((r) => {
      const h = r.poHealth;
      // a reconnect after the connection broke updates the integration: treat it as connected again
      const reconnected = h?.state === 'broken' && !r.refreshNeeded && !!h.lastCheckedAt && !!r.updatedAt && r.updatedAt > h.lastCheckedAt;
      return {
        integrationId: r.id,
        organizationId: r.organizationId,
        platform: r.providerIdentifier,
        name: r.name,
        expiresAt: r.tokenExpiration,
        lastRefreshedAt: h?.lastRefreshedAt ?? r.updatedAt,
        health: r.refreshNeeded ? 'broken' : reconnected ? 'connected' : (h?.state ?? 'connected'),
      };
    });
  }

  async saveHealth(integrationId: string, u: HealthUpdate) {
    const integ = await this._integration.model.integration.findUnique({ where: { id: integrationId }, select: { organizationId: true } });
    if (!integ) return;
    const data = {
      state: u.state,
      lastCheckedAt: u.checkedAt,
      ...(u.nextRefreshAt !== undefined ? { nextRefreshAt: u.nextRefreshAt } : {}),
      ...(u.lastError !== undefined ? { lastError: u.lastError } : {}),
      ...(u.refreshedAt ? { lastRefreshedAt: u.refreshedAt } : {}),
    };
    await this._health.model.connectionHealth.upsert({
      where: { integrationId },
      create: { integrationId, organizationId: integ.organizationId, ...data },
      update: data,
      select: { id: true },
    });
  }
}
