/**
 * TEST DOUBLE. Stands in for Temporal in engine tests: `tick()` is one run of
 * the reconciler Schedule, and each due target starts one publish "workflow"
 * (publish, then verify), as postonce.publish.workflow does. Workflow state is
 * a Map that tests can wipe to prove Postgres alone drives delivery (AR-2.1).
 */
import { PublishingEngine } from '../engine';
import type { AdapterLookup } from '../adapter';
import type { PublishingStore } from '../store';

export class FakeClock {
  constructor(public now: Date) {}
  get = () => new Date(this.now.getTime());
  advance(ms: number) {
    this.now = new Date(this.now.getTime() + ms);
  }
  set(iso: string) {
    this.now = new Date(iso);
  }
}

export class SchedulerHarness {
  /** running publish workflows by target ID, like Temporal's workflow IDs */
  readonly running = new Map<string, Promise<unknown>>();
  readonly errors: unknown[] = [];
  private workerN = 0;
  engine: PublishingEngine;

  constructor(
    private readonly store: PublishingStore,
    private readonly adapters: AdapterLookup,
    readonly clock: FakeClock,
  ) {
    this.engine = this.newWorker();
  }

  newWorker() {
    return new PublishingEngine({
      store: this.store,
      adapters: this.adapters,
      clock: this.clock.get,
      random: () => 0.5,
      workerId: `worker-${++this.workerN}`,
      baseUrl: 'https://beeverywhere.org',
    });
  }

  /** a restarted worker process: new identity, in-flight work abandoned */
  restartWorker() {
    this.running.clear();
    this.engine = this.newWorker();
  }

  /** AR-2.1: all workflow state gone (Temporal history deleted) */
  wipeWorkflowState() {
    this.running.clear();
  }

  /** one reconciler run; resolves when the publish workflows it started have settled (hung ones are abandoned) */
  async tick() {
    const result = await this.engine.reconcile(100);
    const started: Promise<unknown>[] = [];
    for (const t of result.dispatch) {
      if (this.running.has(t.id)) continue; // workflow ID already running
      const run = (async () => {
        const r = await this.engine.publish(t.id);
        if (r.status === 'published') await this.engine.verify(t.id);
        return r;
      })()
        .catch((e) => this.errors.push(e))
        .finally(() => this.running.delete(t.id));
      this.running.set(t.id, run);
      started.push(run);
    }
    // let settled workflows finish; hung ones stay pending forever
    await Promise.race([Promise.allSettled(started), new Promise((r) => setTimeout(r, 5))]);
    return result;
  }

  /** run ticks every `everyMs` until `untilIso` */
  async runUntil(untilIso: string, everyMs = 60_000) {
    const until = Date.parse(untilIso);
    while (this.clock.now.getTime() < until) {
      this.clock.advance(everyMs);
      await this.tick();
    }
  }
}
