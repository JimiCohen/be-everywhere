import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { BestPostsService } from '@gitroom/nestjs-libraries/postonce/composer/best.service';
import { ReusePostDto } from '@gitroom/nestjs-libraries/dtos/postonce/schedule.dto';

/** What did best on an account, and using it on the others (D-228). Nothing here is sent. Every call is scoped to the caller's organization (AR-0.1). */
@ApiTags('PostOnce')
@Controller('/postonce/best')
export class PostOnceBestController {
  constructor(private _best: BestPostsService) {}

  /** The account's own posts, best first, and where each already went. Read live and stored nowhere. */
  @Get('/:id')
  list(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._best.list(org.id, id);
  }

  /** Writes one of them for the chosen channels and saves the versions as a draft. */
  @Post('/:id/draft')
  reuse(@GetOrgFromRequest() org: Organization, @GetUserFromRequest() user: User, @Param('id') id: string, @Body() body: ReusePostDto) {
    return this._best.reuse(org.id, user.id, id, body);
  }
}
