import { schedulerStaleAlerts, type AlertInput } from '../alerts/alerts';

/**
 * The reconciler's trigger lives outside workflow state (AR-2.2, D-013): the
 * backend creates the Temporal Schedule at every boot (idempotent), and a
 * watchdog in the backend alarms when the last reconciler run is older than
 * 3 minutes, then re-ensures the Schedule.
 */

export const RECONCILER_SCHEDULE_ID = 'postonce-reconciler';
export const RECONCILER_WORKFLOW = 'postonceReconcileWorkflowV1';
export const RECONCILER_RUN = 'reconciler';
export const STALE_AFTER_MS = 3 * 60_000;

/** The part of Temporal's ScheduleClient this needs. */
export interface ScheduleClientLike {
  create(options: {
    scheduleId: string;
    spec: { intervals: { every: string }[] };
    action: { type: 'startWorkflow'; workflowType: string; taskQueue: string; workflowId: string; args: unknown[] };
    policies: { overlap: 'SKIP'; catchupWindow: string };
  }): Promise<unknown>;
  getHandle(scheduleId: string): {
    describe(): Promise<{ state: { paused: boolean } }>;
    unpause(note?: string): Promise<void>;
  };
}

export async function ensureReconcilerSchedule(client: ScheduleClientLike): Promise<'created' | 'exists' | 'unpaused'> {
  try {
    await client.create({
      scheduleId: RECONCILER_SCHEDULE_ID,
      spec: { intervals: [{ every: '60s' }] },
      action: { type: 'startWorkflow', workflowType: RECONCILER_WORKFLOW, taskQueue: 'main', workflowId: 'postonce-reconcile', args: [] },
      // one run at a time; a missed tick is not replayed, the next one covers it
      policies: { overlap: 'SKIP', catchupWindow: '1 minute' },
    });
    return 'created';
  } catch (e) {
    if ((e as Error)?.name !== 'ScheduleAlreadyRunning') throw e;
  }
  const handle = client.getHandle(RECONCILER_SCHEDULE_ID);
  const d = await handle.describe();
  if (d.state.paused) {
    await handle.unpause('PostOnce backend boot: the reconciler must run (AR-2.2)');
    return 'unpaused';
  }
  return 'exists';
}

export function schedulerHealth(lastRunAt: Date | null, now: Date) {
  const ageMs = lastRunAt ? now.getTime() - lastRunAt.getTime() : null;
  return { ok: ageMs !== null && ageMs <= STALE_AFTER_MS, lastRunAt, ageSec: ageMs === null ? null : Math.round(ageMs / 1000) };
}

export interface WatchdogStore {
  getRun(name: string): Promise<{ lastRunAt: Date | null } | null>;
  /** false if this stale episode was already alerted */
  markStaleAlerted(name: string, at: Date): Promise<boolean>;
  organizationsWithPendingTargets(): Promise<string[]>;
  addAlerts(alerts: AlertInput[]): Promise<void>;
}

export class SchedulerWatchdog {
  constructor(
    private readonly deps: {
      store: WatchdogStore;
      schedules: ScheduleClientLike | null;
      clock?: () => Date;
      baseUrl: string;
    },
  ) {}

  async check() {
    const now = (this.deps.clock ?? (() => new Date()))();
    const run = await this.deps.store.getRun(RECONCILER_RUN);
    const health = schedulerHealth(run?.lastRunAt ?? null, now);
    if (health.ok) return health;

    if (await this.deps.store.markStaleAlerted(RECONCILER_RUN, now)) {
      for (const organizationId of await this.deps.store.organizationsWithPendingTargets()) {
        await this.deps.store.addAlerts(
          schedulerStaleAlerts({ organizationId, lastRunAt: health.lastRunAt, eventKey: `${organizationId}:${now.toISOString()}`, baseUrl: this.deps.baseUrl }),
        );
      }
    }
    // self-heal: the Schedule may have been deleted or paused
    if (this.deps.schedules) await ensureReconcilerSchedule(this.deps.schedules).catch(() => undefined);
    return health;
  }
}
