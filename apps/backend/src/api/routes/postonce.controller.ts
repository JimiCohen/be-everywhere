import { Body, Controller, Get, HttpException, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { PostOnceSchedulerService } from '@gitroom/nestjs-libraries/postonce/publishing/scheduler.service';
import { PushSubscriptionDto, PushUnsubscribeDto } from '@gitroom/nestjs-libraries/postonce/alerts/push-subscription.dto';

/** PostOnce Failure centre and alert devices (AR-2.8, AR-2.14). Every call is scoped to the caller's organization (AR-0.1). */
@ApiTags('PostOnce')
@Controller('/postonce')
export class PostOnceController {
  constructor(private _scheduler: PostOnceSchedulerService) {}

  @Get('/failures')
  failures(@GetOrgFromRequest() org: Organization) {
    return this._scheduler.listFailures(org.id);
  }

  @Post('/failures/:id/retry')
  async retry(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Param('id') id: string) {
    if (!(await this._scheduler.retry(org.id, id, user.id))) throw new HttpException('This post can no longer be retried.', 409);
    return { ok: true };
  }

  @Post('/failures/:id/reschedule')
  async reschedule(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Param('id') id: string) {
    const slot = await this._scheduler.reschedule(org.id, id, user.id);
    if (!slot) throw new HttpException('This post can no longer be rescheduled.', 409);
    return slot;
  }

  @Post('/failures/:id/done')
  async done(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Param('id') id: string) {
    if (!(await this._scheduler.markDone(org.id, id, user.id))) throw new HttpException('This post can no longer be marked as posted.', 409);
    return { ok: true };
  }

  @Post('/failures/:id/skip')
  async skip(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Param('id') id: string) {
    if (!(await this._scheduler.skip(org.id, id, user.id))) throw new HttpException('This post can no longer be skipped.', 409);
    return { ok: true };
  }

  @Get('/push')
  async push(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User) {
    return { ...this._scheduler.pushKey(), ...(await this._scheduler.pushStatus(org.id, user.id)) };
  }

  @Post('/push/subscribe')
  async subscribe(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Body() body: PushSubscriptionDto) {
    if (!(await this._scheduler.subscribePush(org.id, user.id, body))) throw new HttpException('This browser push service is not supported.', 400);
    return { ok: true };
  }

  @Post('/push/unsubscribe')
  async unsubscribe(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Body() body: PushUnsubscribeDto) {
    return { ok: await this._scheduler.unsubscribePush(org.id, user.id, body.endpoint) };
  }
}

/** Public scheduler health for uptime checks (AR-2.2): 503 when the reconciler has not run for 3 minutes. Returns no organization data. */
@ApiTags('PostOnce')
@Controller('/postonce/health')
export class PostOnceHealthController {
  constructor(private _scheduler: PostOnceSchedulerService) {}

  @Get('/scheduler')
  async scheduler() {
    const health = await this._scheduler.schedulerHealth();
    if (!health.ok) throw new HttpException(health, 503);
    return health;
  }
}
