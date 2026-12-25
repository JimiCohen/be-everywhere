import { Injectable } from '@nestjs/common';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { PublishingRepository } from '../publishing/publishing.repository';
import type { AlertInput } from '../alerts/alerts';
import type { RawResponse } from '../publishing/errors';
import { ConnectionsRepository } from './connections.repository';
import type { HealthUpdate, TokenStore } from './token-plan';

/**
 * TokenStore over Postgres and upstream's refresh flow. The credentials are
 * loaded and decrypted here, inside the activity, from the integration ID;
 * they never leave this method (AR-8.7) and are never logged.
 */
@Injectable()
export class ConnectionsService implements TokenStore {
  constructor(
    private _connections: ConnectionsRepository,
    private _publishing: PublishingRepository,
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService,
  ) {}

  listConnections() {
    return this._connections.listConnections();
  }

  async refresh(integrationId: string): Promise<{ ok: true } | { ok: false; raw: RawResponse }> {
    const [facts] = await this._connections.listConnections(integrationId);
    if (!facts) return { ok: false, raw: { code: 'integration_gone' } };
    const integration = await this._integrationService.getIntegrationById(facts.organizationId, integrationId);
    if (!integration) return { ok: false, raw: { code: 'integration_gone' } };
    try {
      const refreshed = await this._refreshIntegrationService.refresh(
        await this._integrationService.decryptTokens(integration),
        'PostOnce proactive refresh (AR-3.2)',
      );
      return refreshed ? { ok: true } : { ok: false, raw: { code: 'refresh_rejected' } };
    } catch (e) {
      // keep only the status and code: an error message may echo request details
      const err = e as { status?: number; response?: { status?: number }; code?: string };
      return { ok: false, raw: { httpStatus: err.status ?? err.response?.status, code: typeof err.code === 'string' ? err.code : 'refresh_error' } };
    }
  }

  saveHealth(integrationId: string, update: HealthUpdate) {
    return this._connections.saveHealth(integrationId, update);
  }

  addAlerts(alerts: AlertInput[]) {
    return this._publishing.addAlerts(alerts);
  }
}
