import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { DraftService } from '@gitroom/nestjs-libraries/postonce/composer/draft.service';
import { DraftDto, DraftTableDto, DraftTableSaveDto } from '@gitroom/nestjs-libraries/dtos/postonce/schedule.dto';

/** Drafts of the Schedule screen and posts from a table (D-226). Nothing here is sent. Every call is scoped to the caller's organization (AR-0.1). */
@ApiTags('PostOnce')
@Controller('/postonce/drafts')
export class PostOnceDraftController {
  constructor(private _drafts: DraftService) {}

  @Get('/')
  list(@GetOrgFromRequest() org: Organization) {
    return this._drafts.list(org.id);
  }

  @Post('/')
  create(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Body() body: DraftDto) {
    return this._drafts.create(org.id, user.id, body);
  }

  /** Every row of a table with what is wrong with it, without saving anything. */
  @Post('/table/check')
  checkTable(@GetOrgFromRequest() org: Organization, @Body() body: DraftTableDto) {
    return this._drafts.checkTable(org.id, body.csv, body.timeZone);
  }

  /** Saves the good rows the person chose as drafts. */
  @Post('/table')
  saveTable(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Body() body: DraftTableSaveDto) {
    return this._drafts.saveTable(org.id, user.id, body.csv, body.timeZone, body.rows);
  }

  @Put('/:id')
  update(@GetOrgFromRequest() org: Organization, @Param('id') id: string, @Body() body: DraftDto) {
    return this._drafts.update(org.id, id, body, body.seen ? new Date(body.seen) : undefined);
  }

  @Delete('/:id')
  remove(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._drafts.remove(org.id, id);
  }
}
