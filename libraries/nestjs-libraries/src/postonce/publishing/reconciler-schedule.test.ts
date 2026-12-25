import { describe, expect, it } from 'vitest';
import {
  RECONCILER_RUN,
  RECONCILER_SCHEDULE_ID,
  STALE_AFTER_MS,
  SchedulerWatchdog,
  ensureReconcilerSchedule,
  schedulerHealth,
  type ScheduleClientLike,
  type WatchdogStore,
} from './reconciler-schedule';

class FakeSchedules implements ScheduleClientLike {
  schedules = new Map<string, { paused: boolean; options: unknown }>();
  creates = 0;
  async create(options: { scheduleId: string }) {
    this.creates++;
    if (this.schedules.has(options.scheduleId)) {
      throw Object.assign(new Error('Schedule already exists and is running'), { name: 'ScheduleAlreadyRunning' });
    }
    this.schedules.set(options.scheduleId, { paused: false, options });
  }
  getHandle(id: string) {
    return {
      describe: async () => ({ state: { paused: this.schedules.get(id)!.paused } }),
      unpause: async () => {
        this.schedules.get(id)!.paused = false;
      },
    };
  }
}

describe('AR-2.2 the reconciler Schedule is re-created at every boot', () => {
  it('AR-2.2 creates a 60 s Schedule for the reconcile workflow', async () => {
    const c = new FakeSchedules();
    expect(await ensureReconcilerSchedule(c)).toBe('created');
    const opts = c.schedules.get(RECONCILER_SCHEDULE_ID)!.options as {
      spec: { intervals: { every: string }[] };
      action: { workflowType: string; taskQueue: string };
      policies: { overlap: string };
    };
    expect(opts.spec.intervals[0].every).toBe('60s');
    expect(opts.action.workflowType).toBe('postonceReconcileWorkflowV1');
    expect(opts.action.taskQueue).toBe('main');
    expect(opts.policies.overlap).toBe('SKIP');
  });

  it('AR-2.2 Schedule deleted, backend restarted: the Schedule exists again', async () => {
    const c = new FakeSchedules();
    await ensureReconcilerSchedule(c);
    c.schedules.clear(); // deleted with the workflow state
    expect(await ensureReconcilerSchedule(c)).toBe('created');
    expect(c.schedules.has(RECONCILER_SCHEDULE_ID)).toBe(true);
  });

  it('AR-2.2 an existing Schedule is kept, and unpaused if someone paused it', async () => {
    const c = new FakeSchedules();
    await ensureReconcilerSchedule(c);
    c.schedules.get(RECONCILER_SCHEDULE_ID)!.paused = true;
    expect(await ensureReconcilerSchedule(c)).toBe('unpaused');
    expect(c.schedules.get(RECONCILER_SCHEDULE_ID)!.paused).toBe(false);
    expect(await ensureReconcilerSchedule(c)).toBe('exists');
  });
});

describe('AR-2.2 staleness health check', () => {
  const now = new Date('2027-01-15T09:00:00Z');

  it('AR-2.2 healthy within 3 minutes, stale after', () => {
    expect(schedulerHealth(new Date(now.getTime() - STALE_AFTER_MS + 1000), now).ok).toBe(true);
    expect(schedulerHealth(new Date(now.getTime() - STALE_AFTER_MS - 1000), now).ok).toBe(false);
    expect(schedulerHealth(null, now)).toMatchObject({ ok: false, lastRunAt: null });
    expect(STALE_AFTER_MS).toBe(3 * 60_000);
  });

  class FakeRuns implements WatchdogStore {
    lastRunAt: Date | null = null;
    alertedAt: Date | null = null;
    alerts: { dedupeKey: string; organizationId: string; channel: string }[] = [];
    async getRun() {
      return { lastRunAt: this.lastRunAt };
    }
    async markStaleAlerted(_name: string, at: Date) {
      if (this.alertedAt) return false;
      this.alertedAt = at;
      return true;
    }
    async organizationsWithPendingTargets() {
      return ['org_1'];
    }
    async addAlerts(a: { dedupeKey: string; organizationId: string; channel: string }[]) {
      this.alerts.push(...a);
    }
  }

  it('AR-2.2 reconciler stopped: the alarm fires once per episode and the Schedule is re-ensured', async () => {
    const runs = new FakeRuns();
    runs.lastRunAt = new Date(now.getTime() - 10 * 60_000);
    const schedules = new FakeSchedules();
    let t = now;
    const w = new SchedulerWatchdog({ store: runs, schedules, clock: () => t, baseUrl: 'https://beeverywhere.org' });
    const r1 = await w.check();
    expect(r1.ok).toBe(false);
    expect(runs.alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
    expect(schedules.schedules.has(RECONCILER_SCHEDULE_ID)).toBe(true);
    t = new Date(now.getTime() + 60_000);
    await w.check();
    expect(runs.alerts.filter((a) => a.channel === 'email')).toHaveLength(1);
    expect(RECONCILER_RUN).toBe('reconciler');
  });

  it('AR-2.2 a healthy reconciler raises nothing', async () => {
    const runs = new FakeRuns();
    runs.lastRunAt = new Date(now.getTime() - 30_000);
    const w = new SchedulerWatchdog({ store: runs, schedules: new FakeSchedules(), clock: () => now, baseUrl: 'x' });
    expect((await w.check()).ok).toBe(true);
    expect(runs.alerts).toHaveLength(0);
  });
});
