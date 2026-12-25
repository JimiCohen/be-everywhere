import { Body, Controller, Delete, Get, HttpException, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { AuthorizationActions, Sections } from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { VoiceProfileError, VoiceProfileService } from '@gitroom/nestjs-libraries/postonce/voice/voice-profile.service';
import { HandleMapError, HandleMapService } from '@gitroom/nestjs-libraries/postonce/handles/handle-map.service';
import { HandleMapEntryDto, VoiceProfileDto } from '@gitroom/nestjs-libraries/dtos/postonce/voice.dto';

/** The workspace voice profile (AR-8.1) and handle map (ALL-3). Both change the checks for the whole workspace, so only admins edit them. */
@ApiTags('PostOnce')
@Controller('/postonce/voice')
export class PostOnceVoiceController {
  constructor(
    private _voice: VoiceProfileService,
    private _handles: HandleMapService,
  ) {}

  @Get('/')
  get(@GetOrgFromRequest() org: Organization) {
    return this._voice.get(org.id);
  }

  @Put('/')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async update(@GetOrgFromRequest() org: Organization, @Body() body: VoiceProfileDto) {
    try {
      return await this._voice.update(org.id, body);
    } catch (e) {
      if (e instanceof VoiceProfileError) throw new HttpException(e.message, 400);
      throw e;
    }
  }

  @Get('/handles')
  handles(@GetOrgFromRequest() org: Organization) {
    return this._handles.list(org.id);
  }

  @Post('/handles')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async saveHandle(@GetOrgFromRequest() org: Organization, @Body() body: HandleMapEntryDto) {
    try {
      return await this._handles.save(org.id, body);
    } catch (e) {
      if (e instanceof HandleMapError) throw new HttpException(e.message, 400);
      throw e;
    }
  }

  @Delete('/handles/:id')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async removeHandle(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    await this._handles.remove(org.id, id);
    return { ok: true };
  }
}
