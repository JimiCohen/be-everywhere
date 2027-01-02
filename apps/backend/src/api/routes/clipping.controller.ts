import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { WorkspaceUploadsGuard } from '@gitroom/nestjs-libraries/postonce/account/workspace-uploads.guard';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { ClippingService } from '@gitroom/nestjs-libraries/database/prisma/clipping/clipping.service';
import { ClippingDto } from '@gitroom/nestjs-libraries/dtos/clipping/clipping.dto';

@ApiTags('Clipping')
@Controller('/clipping')
export class ClippingController {
  constructor(private _clippingService: ClippingService) {}

  // PostOnce (D-208): clips are stored files too
  @UseGuards(WorkspaceUploadsGuard)
  @Post('/')
  startClipping(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ClippingDto
  ) {
    return this._clippingService.startClipping(org, body);
  }

  @Get('/')
  getClippings(
    @GetOrgFromRequest() org: Organization,
    @Query('page') page: number
  ) {
    return this._clippingService.getClippings(org.id, page);
  }

  @Get('/:id')
  getClipping(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._clippingService.getClipping(org.id, id);
  }
}
