import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { ComposeService } from '@gitroom/nestjs-libraries/postonce/composer/compose.service';
import { ComposeDto } from '@gitroom/nestjs-libraries/dtos/postonce/compose.dto';

/** PostOnce compose flow (Phase 2b): one master caption, an adapted version per channel. Scoped to the caller's organization (AR-0.1). */
@ApiTags('PostOnce')
@Controller('/postonce/compose')
export class PostOnceComposeController {
  constructor(private _compose: ComposeService) {}

  /** Whether adapted captions can be written (the AI key is set), and whether this workspace can send files. */
  @Get('/status')
  status(@GetOrgFromRequest() org: Organization) {
    return this._compose.status(org.id);
  }

  /** Writes the versions asked for; nothing is saved or posted. */
  @Post('/adapt')
  adapt(@GetOrgFromRequest() org: Organization, @Body() body: ComposeDto) {
    return this._compose.adapt(org.id, body);
  }
}
