import { Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { DirectUploadService, GIVE_UP_AFTER_MS } from '../storage/direct-upload.service';
import { PublishingRepository } from './publishing.repository';
import { ensureReconcilerSchedule, SchedulerWatchdog, type ScheduleClientLike } from './reconciler-schedule';
import { appUrl } from './scheduler.service';

const WATCHDOG_EVERY_MS = 60_000;
const OLD_UPLOADS_EVERY_MS = 3600_000;

/**
 * Backend side of the reconciler (AR-2.1, AR-2.2, D-013): re-creates the
 * Temporal Schedule at every boot, then checks the heartbeat every minute and
 * alerts once per stale episode. Safe to run on several instances: the
 * Schedule create is idempotent and the stale alert is claimed in Postgres.
 */
@Injectable()
export class PostOnceReconcilerRegister implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PostOnceReconcilerRegister.name);
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(
    private _temporalService: TemporalService,
    private _publishing: PublishingRepository,
    private _directUploads: DirectUploadService,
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
    const check = () => {
      watchdog.check().catch((e: unknown) => this.logger.error(`Scheduler watchdog failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    // files a browser began to send to the bucket and never finished (D-230); the error of the storage names its server, so only its kind is logged
    const giveUp = () => {
      this._directUploads.giveUpOld().catch((e: unknown) => this.logger.error(`Could not remove unfinished uploads: ${e instanceof Error ? e.name : 'error'}`));
    };
    giveUp();
    // files that came into the bucket and were never written down (D-232)
    const count = () => {
      this._directUploads.withoutRow().catch((e: unknown) => this.logger.error(`Could not count files without a row: ${e instanceof Error ? e.name : 'error'}`));
    };
    count();
    this.timers = [setInterval(check, WATCHDOG_EVERY_MS), setInterval(giveUp, OLD_UPLOADS_EVERY_MS), setInterval(count, GIVE_UP_AFTER_MS)];
    for (const timer of this.timers) timer.unref?.();
  }

  onModuleDestroy() {
    for (const timer of this.timers) clearInterval(timer);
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
