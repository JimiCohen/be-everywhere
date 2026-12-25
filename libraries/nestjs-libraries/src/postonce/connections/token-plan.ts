import { connectionAlerts, type AlertInput } from '../alerts/alerts';
import { getProfile } from '../profiles';
import type { PlatformProfile } from '../profiles/profile.schema';
import { classifyHttpFailure, type RawResponse } from '../publishing/errors';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Proactive token refresh (AR-3.2, AR-3.3, AR-3.4, AR-3.7). The cadence comes
 * from each platform profile; refresh happens on the token schedule, never at
 * publish time. Non-refreshable tokens alert ahead of expiry instead.
 */

export type TokenPlan =
  | { kind: 'refresh'; at: Date }
  | { kind: 'expiry_alerts'; expiresAt: Date; alerts: { stage: string; at: Date }[] }
  | { kind: 'unknown'; reason: string };

function stageLabel(sec: number) {
  return sec > 2 * 86_400 && sec % 86_400 === 0 ? `${sec / 86_400}d` : `${Math.round(sec / 3600)}h`;
}

export function planToken(profile: PlatformProfile, facts: { expiresAt: Date | null; lastRefreshedAt: Date | null }): TokenPlan {
  const t = profile.tokens;
  const { expiresAt, lastRefreshedAt } = facts;

  if (!t.refreshable.value) {
    if (!t.expiryAlertsSec) return { kind: 'unknown', reason: `${profile.displayName} tokens are not refreshable and the profile sets no expiry alerts.` };
    if (!expiresAt) return { kind: 'unknown', reason: `The ${profile.displayName} token expiry is not known.` };
    return {
      kind: 'expiry_alerts',
      expiresAt,
      alerts: [...t.expiryAlertsSec.value]
        .sort((a, b) => b - a)
        .map((sec) => ({ stage: stageLabel(sec), at: new Date(expiresAt.getTime() - sec * 1000) })),
    };
  }

  const candidates: number[] = [];
  const f = t.refreshAtFraction?.value;
  if (f !== undefined) {
    const ttlMs = t.accessTtlSec ? t.accessTtlSec.value * 1000 : expiresAt && lastRefreshedAt ? expiresAt.getTime() - lastRefreshedAt.getTime() : null;
    if (ttlMs && expiresAt) candidates.push(expiresAt.getTime() - (1 - f) * ttlMs);
    else if (ttlMs && lastRefreshedAt) candidates.push(lastRefreshedAt.getTime() + f * ttlMs);
  }
  if (t.refreshEverySec && lastRefreshedAt) candidates.push(lastRefreshedAt.getTime() + t.refreshEverySec.value * 1000);
  if (!candidates.length) return { kind: 'unknown', reason: `${BRAND.name} does not know when the ${profile.displayName} token expires.` };
  return { kind: 'refresh', at: new Date(Math.min(...candidates)) };
}

export interface ConnectionFacts {
  integrationId: string;
  organizationId: string;
  /** Postiz provider identifier */
  platform: string;
  /** account name, for alerts */
  name: string;
  expiresAt: Date | null;
  lastRefreshedAt: Date | null;
  health: 'connected' | 'expiring' | 'broken' | string;
}

export interface HealthUpdate {
  state: 'connected' | 'expiring' | 'broken';
  nextRefreshAt?: Date | null;
  lastError?: string | null;
  /** set when a refresh just succeeded */
  refreshedAt?: Date;
  checkedAt: Date;
}

export interface TokenStore {
  /** active integrations (not deleted, not disabled); no credentials */
  listConnections(): Promise<ConnectionFacts[]>;
  /** refresh by ID; the implementation loads and stores the credentials itself (AR-8.7) */
  refresh(integrationId: string): Promise<{ ok: true } | { ok: false; raw: RawResponse }>;
  saveHealth(integrationId: string, update: HealthUpdate): Promise<void>;
  addAlerts(alerts: AlertInput[]): Promise<void>;
}

export interface TokenTickResult {
  refreshed: number;
  alerted: number;
  skipped: number;
  errors: { integrationId: string; message: string }[];
}

export class TokenScheduler {
  constructor(private readonly deps: { store: TokenStore; clock?: () => Date; baseUrl: string }) {}

  async tick(): Promise<TokenTickResult> {
    const { store, baseUrl } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: TokenTickResult = { refreshed: 0, alerted: 0, skipped: 0, errors: [] };

    for (const c of await store.listConnections()) {
      try {
        const profile = getProfile(c.platform);
        if (!profile) {
          result.skipped++;
          continue;
        }
        if (c.health === 'broken') continue; // waits for a reconnect; already alerted
        const plan = planToken(profile, c);

        if (plan.kind === 'unknown') {
          await store.saveHealth(c.integrationId, { state: 'connected', lastError: plan.reason, checkedAt: now });
          result.skipped++;
          continue;
        }

        if (plan.kind === 'expiry_alerts') {
          const due = plan.alerts.filter((a) => a.at <= now && now < plan.expiresAt).pop();
          if (due) {
            await store.addAlerts(
              connectionAlerts({
                organizationId: c.organizationId,
                integrationId: c.integrationId,
                platformName: profile.displayName,
                kind: 'token_expiring',
                reason: `The ${profile.displayName} connection for ${c.name} expires on ${plan.expiresAt.toISOString().slice(0, 10)} and cannot be renewed automatically.`,
                eventKey: `${plan.expiresAt.toISOString()}:${due.stage}`,
                baseUrl,
              }),
            );
            result.alerted++;
          }
          await store.saveHealth(c.integrationId, { state: due ? 'expiring' : 'connected', nextRefreshAt: null, checkedAt: now });
          continue;
        }

        if (plan.at > now) {
          await store.saveHealth(c.integrationId, { state: 'connected', nextRefreshAt: plan.at, checkedAt: now });
          continue;
        }

        const r = await store.refresh(c.integrationId);
        // `in` narrows without strictNullChecks too (the backend build has it off)
        if (!('raw' in r)) {
          result.refreshed++;
          await store.saveHealth(c.integrationId, { state: 'connected', lastError: null, refreshedAt: now, checkedAt: now });
          continue;
        }

        const f = classifyHttpFailure(r.raw, profile.displayName);
        if (f.class === 'transient') {
          await store.saveHealth(c.integrationId, { state: 'connected', lastError: f.reason, checkedAt: now });
          continue;
        }
        await store.saveHealth(c.integrationId, { state: 'broken', lastError: f.reason, checkedAt: now });
        await store.addAlerts(
          connectionAlerts({
            organizationId: c.organizationId,
            integrationId: c.integrationId,
            platformName: profile.displayName,
            kind: 'connection_broken',
            reason: `${profile.displayName} refused to renew the connection for ${c.name}. ${f.reason}`,
            eventKey: now.toISOString(),
            baseUrl,
          }),
        );
        result.alerted++;
      } catch (e) {
        result.errors.push({ integrationId: c.integrationId, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return result;
  }
}
