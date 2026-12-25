import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { AuthorizationActions, Sections } from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { GoldenRunService } from '@gitroom/nestjs-libraries/postonce/captions/golden/golden-run.service';
import { GoldenRunDto } from '@gitroom/nestjs-libraries/dtos/postonce/compose.dto';

/** Golden-set runs (NEXT step 5). Each run costs model calls, so only workspace admins start one. */
@ApiTags('PostOnce')
@Controller('/postonce/golden')
export class PostOnceGoldenController {
  constructor(private _golden: GoldenRunService) {}

  @Post('/run')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  run(@GetOrgFromRequest() org: Organization, @Body() body: GoldenRunDto) {
    return this._golden.start(org.id, body);
  }

  @Get('/run/:runId')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  result(@GetOrgFromRequest() org: Organization, @Param('runId') runId: string) {
    return this._golden.result(org.id, runId);
  }
}
