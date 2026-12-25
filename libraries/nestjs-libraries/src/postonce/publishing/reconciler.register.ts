import { Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { PublishingRepository } from './publishing.repository';
import { ensureReconcilerSchedule, SchedulerWatchdog, type ScheduleClientLike } from './reconciler-schedule';
import { appUrl } from './scheduler.service';

const WATCHDOG_EVERY_MS = 60_000;

/**
 * Backend side of the reconciler (AR-2.1, AR-2.2, D-013): re-creates the
 * Temporal Schedule at every boot, then checks the heartbeat every minute and
 * alerts once per stale episode. Safe to run on several instances: the
 * Schedule create is idempotent and the stale alert is claimed in Postgres.
 */
@Injectable()
export class PostOnceReconcilerRegister implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PostOnceReconcilerRegister.name);
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private _temporalService: TemporalService,
    private _publishing: PublishingRepository,
  ) {}

  private schedules(): ScheduleClientLike | null {
    const schedule = this._temporalService.client?.getRawClient()?.schedule;
    return schedule ? (schedule as unknown as ScheduleClientLike) : null;
  }

  async onModuleInit() {
    if (!appUrl()) this.logger.error('FRONTEND_URL is not set: PostOnce alert links will not open from email or push.');
    const schedules = this.schedules();
    if (schedules) {
      try {
        this.logger.log(`Reconciler schedule: ${await ensureReconcilerSchedule(schedules)}`);
      } catch (e) {
        this.logger.error(`Could not set up the reconciler schedule: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    const watchdog = new SchedulerWatchdog({ store: this._publishing, schedules, baseUrl: appUrl() });
    this.timer = setInterval(() => {
      watchdog.check().catch((e: unknown) => this.logger.error(`Scheduler watchdog failed: ${e instanceof Error ? e.message : String(e)}`));
    }, WATCHDOG_EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}

@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [PostOnceReconcilerRegister],
  get exports() {
    return this.providers;
  },
})
export class PostOnceReconcilerRegisterModule {}
