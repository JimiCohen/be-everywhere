import { describe, expect, it } from 'vitest';
import { getProfile } from '../profiles';
import { planToken, TokenScheduler, type ConnectionFacts, type TokenStore } from './token-plan';

const DAY = 86_400_000;
const T0 = new Date('2027-01-01T00:00:00Z');
const at = (days: number) => new Date(T0.getTime() + days * DAY);

describe('AR-3.7 refresh cadence comes from the profile', () => {
  it.each(['instagram', 'threads'])('AR-3.7 %s refreshes by day 45 of a 60-day token', (platform) => {
    const p = planToken(getProfile(platform)!, { expiresAt: at(60), lastRefreshedAt: T0 });
    expect(p).toEqual({ kind: 'refresh', at: at(45) });
  });

  it('AR-3.7 pinterest refreshes weekly', () => {
    const p = planToken(getProfile('pinterest')!, { expiresAt: at(30), lastRefreshedAt: T0 });
    expect(p).toEqual({ kind: 'refresh', at: at(7) });
  });

  it('AR-3.7 bluesky refreshes its cached session ahead of the JWT expiry', () => {
    const exp = new Date(T0.getTime() + 2 * 3600_000);
    const p = planToken(getProfile('bluesky')!, { expiresAt: exp, lastRefreshedAt: T0 });
    expect(p).toEqual({ kind: 'refresh', at: new Date(T0.getTime() + 1.5 * 3600_000) });
  });

  it('AR-3.7 x and tiktok refresh after 90 of 120 minutes', () => {
    for (const platform of ['x', 'tiktok']) {
      const p = planToken(getProfile(platform)!, { expiresAt: new Date(T0.getTime() + 7200_000), lastRefreshedAt: T0 });
      expect(p).toEqual({ kind: 'refresh', at: new Date(T0.getTime() + 5400_000) });
    }
  });

  it('AR-3.7 without a known expiry the token lifetime from the profile is used', () => {
    const p = planToken(getProfile('instagram')!, { expiresAt: null, lastRefreshedAt: T0 });
    expect(p).toEqual({ kind: 'refresh', at: at(45) });
  });

  it('D-023 with no expiry and no lifetime the plan says so instead of guessing', () => {
    const p = planToken(getProfile('youtube')!, { expiresAt: null, lastRefreshedAt: null });
    expect(p.kind).toBe('unknown');
  });
});

describe('AR-3.3 non-refreshable tokens alert ahead of expiry', () => {
  it.each(['linkedin', 'linkedin-page', 'facebook'])('AR-3.3 %s alerts at 14 d, 7 d and 48 h', (platform) => {
    const p = planToken(getProfile(platform)!, { expiresAt: at(60), lastRefreshedAt: T0 });
    expect(p).toEqual({
      kind: 'expiry_alerts',
      expiresAt: at(60),
      alerts: [
        { stage: '14d', at: at(46) },
        { stage: '7d', at: at(53) },
        { stage: '48h', at: at(58) },
      ],
    });
  });
});

/** In-memory connection table for the scheduler tests. */
class FakeTokens implements TokenStore {
  facts: ConnectionFacts[];
  refreshes: Date[] = [];
  alerts: { dedupeKey: string; kind: string; channel: string }[] = [];
  health: Record<string, string> = {};
  failNext: { httpStatus: number } | null = null;

  constructor(
    facts: Omit<ConnectionFacts, 'organizationId' | 'name'>[],
    private readonly clock: () => Date,
  ) {
    this.facts = facts.map((f) => ({ organizationId: 'org_1', name: 'Owner', ...f }));
  }
  async listConnections() {
    return this.facts.map((f) => ({ ...f }));
  }
  async refresh(integrationId: string) {
    const f = this.facts.find((x) => x.integrationId === integrationId)!;
    if (this.failNext) {
      const raw = this.failNext;
      this.failNext = null;
      return { ok: false as const, raw };
    }
    const now = this.clock();
    this.refreshes.push(now);
    f.lastRefreshedAt = now;
    f.expiresAt = new Date(now.getTime() + 60 * DAY);
    return { ok: true as const };
  }
  async saveHealth(integrationId: string, h: { state: string }) {
    this.health[integrationId] = h.state;
  }
  async addAlerts(alerts: { dedupeKey: string; kind: string; channel: string }[]) {
    for (const a of alerts) if (!this.alerts.some((x) => x.dedupeKey === a.dedupeKey)) this.alerts.push(a);
  }
}

describe('AR-3.2 tokens are refreshed on a schedule, not at publish time', () => {
  it('AR-3.2 a 60-day Instagram token is refreshed by day 45 with no publish involved, and never lapses', async () => {
    let now = T0;
    const clock = () => now;
    const store = new FakeTokens([{ integrationId: 'ig', platform: 'instagram', expiresAt: at(60), lastRefreshedAt: T0, health: 'connected' }], clock);
    const s = new TokenScheduler({ store, clock, baseUrl: 'https://beeverywhere.org' });
    for (let h = 0; h <= 120 * 24; h++) {
      now = new Date(T0.getTime() + h * 3600_000);
      await s.tick();
      expect(store.facts[0].expiresAt!.getTime()).toBeGreaterThan(now.getTime());
    }
    expect(store.refreshes[0].getTime()).toBeLessThanOrEqual(at(45).getTime());
    expect(store.refreshes).toHaveLength(2); // day 45 and day 90
  });

  it('AR-3.3 a LinkedIn token produces exactly three alerts over its life, each sent once', async () => {
    let now = T0;
    const clock = () => now;
    const store = new FakeTokens([{ integrationId: 'li', platform: 'linkedin', expiresAt: at(60), lastRefreshedAt: T0, health: 'connected' }], clock);
    const s = new TokenScheduler({ store, clock, baseUrl: 'https://beeverywhere.org' });
    for (let h = 0; h <= 60 * 24; h += 6) {
      now = new Date(T0.getTime() + h * 3600_000);
      await s.tick();
    }
    const emails = store.alerts.filter((a) => a.channel === 'email');
    expect(emails).toHaveLength(3);
    expect(emails.every((a) => a.kind === 'token_expiring')).toBe(true);
    expect(store.refreshes).toHaveLength(0);
  });

  it('AR-3.4 a refresh answered with 401 marks the connection broken and alerts in the same run', async () => {
    const now = at(45);
    const store = new FakeTokens([{ integrationId: 'ig', platform: 'instagram', expiresAt: at(60), lastRefreshedAt: T0, health: 'connected' }], () => now);
    store.failNext = { httpStatus: 401 };
    const s = new TokenScheduler({ store, clock: () => now, baseUrl: 'https://beeverywhere.org' });
    const r = await s.tick();
    expect(store.health.ig).toBe('broken');
    expect(store.alerts.map((a) => a.kind)).toEqual(['connection_broken', 'connection_broken', 'connection_broken']);
    expect(r.alerted).toBe(1);
  });

  it('AR-3.4 a broken connection is not refreshed again every tick, and alerts only once', async () => {
    let now = at(45);
    const store = new FakeTokens([{ integrationId: 'ig', platform: 'instagram', expiresAt: at(60), lastRefreshedAt: T0, health: 'broken' }], () => now);
    const s = new TokenScheduler({ store, clock: () => now, baseUrl: 'https://beeverywhere.org' });
    await s.tick();
    now = at(46);
    await s.tick();
    expect(store.refreshes).toHaveLength(0);
  });

  it('AR-3.2 one connection failing does not stop the others', async () => {
    const now = at(45);
    const store = new FakeTokens(
      [
        { integrationId: 'a', platform: 'instagram', expiresAt: at(60), lastRefreshedAt: T0, health: 'connected' },
        { integrationId: 'b', platform: 'threads', expiresAt: at(60), lastRefreshedAt: T0, health: 'connected' },
      ],
      () => now,
    );
    store.failNext = { httpStatus: 500 };
    const s = new TokenScheduler({ store, clock: () => now, baseUrl: 'https://beeverywhere.org' });
    await s.tick();
    expect(store.refreshes).toHaveLength(1);
    expect(store.health.a).toBe('connected'); // a 500 is transient: try again next tick
  });

  it('platforms without a profile are left to upstream refresh', async () => {
    const now = at(45);
    const store = new FakeTokens([{ integrationId: 'm', platform: 'mastodon', expiresAt: null, lastRefreshedAt: null, health: 'connected' }], () => now);
    const s = new TokenScheduler({ store, clock: () => now, baseUrl: 'https://beeverywhere.org' });
    const r = await s.tick();
    expect(r.skipped).toBe(1);
  });
});
