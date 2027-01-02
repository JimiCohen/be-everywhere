import { Body, Controller, Get, HttpException, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { ScheduleService } from '@gitroom/nestjs-libraries/postonce/composer/schedule.service';
import { PostOnceSchedulerService } from '@gitroom/nestjs-libraries/postonce/publishing/scheduler.service';
import { ScheduleDto } from '@gitroom/nestjs-libraries/dtos/postonce/schedule.dto';

/** PostOnce schedule flow (Phase 5): check, approve and schedule. Every call is scoped to the caller's organization (AR-0.1). */
@ApiTags('PostOnce')
@Controller('/postonce/schedule')
export class PostOnceScheduleController {
  constructor(
    private _schedule: ScheduleService,
    private _scheduler: PostOnceSchedulerService
  ) {}

  /** The checks, changes and price per channel, without saving anything. */
  @Post('/check')
  check(@GetOrgFromRequest() org: Organization, @Body() body: ScheduleDto) {
    return this._schedule.check(org.id, body);
  }

  /** Schedules versions the owner approved (AR-5.3): each approval is bound to a hash of the text that will post, checked again here. */
  @Post('/')
  async schedule(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Body() body: ScheduleDto) {
    const { plan, created } = await this._schedule.schedule(org.id, user.id, body);
    if (!created) throw new HttpException({ message: 'Nothing was scheduled. Fix the items marked below, then try again.', plan }, 422);
    return { plan, ...created };
  }

  /** Calls off a post that is still waiting for its time (D-171). */
  @Post('/:id/cancel')
  async cancel(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Param('id') id: string) {
    if (!(await this._scheduler.cancel(org.id, id, user.id))) throw new HttpException('This post can no longer be cancelled.', 409);
    return { ok: true };
  }

  /** A post that still waits, as it was written, to be changed (D-226). */
  @Get('/:id/content')
  content(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._schedule.content(org.id, id);
  }

  /** Changes a post nobody has begun to send, after the checks and the approval of a new one (D-226). */
  @Post('/:id/change')
  async change(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Param('id') id: string, @Body() body: ScheduleDto) {
    const { plan, changed } = await this._schedule.change(org.id, user.id, id, body);
    if (!changed) throw new HttpException({ message: 'Nothing was changed. Fix the items marked below, then try again.', plan }, 422);
    return { plan };
  }

  /** Who accepted the invitation to share a post that is out, asked at the platform now (D-200). */
  @Get('/:id/collaborators')
  collaborators(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._schedule.collaborators(org.id, id);
  }

  /** Your channels, and whether PostOnce can publish to each yet. */
  @Get('/channels')
  channels(@GetOrgFromRequest() org: Organization) {
    return this._schedule.channels(org.id);
  }

  /** What a platform with its own posting screen lets this channel choose now, read live (D-183). */
  @Get('/channels/:id/posting')
  posting(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._schedule.posting(org.id, id);
  }

  /** The latest posts that are on this channel's account, read live and stored nowhere (D-209). */
  @Get('/channels/:id/posts')
  ownPosts(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._schedule.ownPosts(org.id, id);
  }

  @Get('/')
  list(@GetOrgFromRequest() org: Organization) {
    return this._schedule.list(org.id);
  }

  /** Estimated platform spend this month (X bills per post). */
  @Get('/cost')
  cost(@GetOrgFromRequest() org: Organization) {
    return this._schedule.monthCost(org.id);
  }
}
