import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { PostOnceSchedulerService } from '@gitroom/nestjs-libraries/postonce/publishing/scheduler.service';
import type {
  PostOncePublishActivityResult,
  PostOnceReconcileActivityResult,
  PostOnceTargetActivityArgs,
  PostOnceTickResult,
} from '@gitroom/nestjs-libraries/postonce/publishing/workflow-args';

/**
 * PostOnce scheduler activities. Arguments are IDs only; every activity loads
 * what it needs from Postgres itself (AR-8.7). Parameters are frozen: a change
 * means a new activity and a new workflow version.
 */
@Injectable()
@Activity()
export class PostOnceActivity {
  constructor(private _scheduler: PostOnceSchedulerService) {}

  @ActivityMethod()
  async postonceReconcile(): Promise<PostOnceReconcileActivityResult> {
    return this._scheduler.reconcileTick();
  }

  @ActivityMethod()
  async postoncePublish(args: PostOnceTargetActivityArgs): Promise<PostOncePublishActivityResult> {
    return this._scheduler.publish(args.targetId);
  }

  @ActivityMethod()
  async postonceVerify(args: PostOnceTargetActivityArgs): Promise<PostOncePublishActivityResult> {
    return this._scheduler.verify(args.targetId);
  }

  @ActivityMethod()
  async postoncePreflight(): Promise<PostOnceTickResult> {
    return this._scheduler.preflightTick();
  }

  @ActivityMethod()
  async postonceTokens(): Promise<PostOnceTickResult> {
    return this._scheduler.tokenTick();
  }

  @ActivityMethod()
  async postonceAlerts(): Promise<PostOnceTickResult> {
    return this._scheduler.alertsTick();
  }
}
