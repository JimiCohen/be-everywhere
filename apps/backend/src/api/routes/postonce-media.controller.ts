import { Body, Controller, Get, HttpException, Param, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { RenditionJobsService } from '@gitroom/nestjs-libraries/postonce/media/rendition.jobs';
import { RenditionService } from '@gitroom/nestjs-libraries/postonce/media/rendition.service';
import { Stores, WorkspaceUploadsGuard } from '@gitroom/nestjs-libraries/postonce/account/workspace-uploads.guard';
import { BuildRenditionsDto, DocumentDto, QuoteCardDto } from '@gitroom/nestjs-libraries/dtos/postonce/media.dto';

/** PostOnce media engine: renditions per platform, quote cards and document carousels. Every call is scoped to the caller's organization (AR-0.1). */
@ApiTags('PostOnce')
@Controller('/postonce/media')
export class PostOnceMediaController {
  constructor(
    private _jobs: RenditionJobsService,
    private _renditions: RenditionService,
  ) {}

  /** Renditions of one media file, with status, progress, changes, issues and any proposal or crop offer. */
  @Get('/:id/renditions')
  list(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._jobs.list(org.id, id);
  }

  /** Starts building renditions in the background; progress shows on the rendition rows. */
  @UseGuards(WorkspaceUploadsGuard)
  @Stores('derived')
  @Post('/:id/renditions')
  async build(@GetOrgFromRequest() org: Organization, @Param('id') id: string, @Body() body: BuildRenditionsDto) {
    return this._jobs.renditions(org.id, id, body.targets);
  }

  /** Starts building a PDF document carousel from pictures, in page order (AR-4.11). */
  @UseGuards(WorkspaceUploadsGuard)
  @Post('/documents')
  async document(@GetOrgFromRequest() org: Organization, @Body() body: DocumentDto) {
    return this._jobs.document(org.id, body.mediaIds, body.platform, body.format);
  }

  /** Makes a quote card from text for a picture-only format (ALL-13) and adds it to the media library. */
  @UseGuards(WorkspaceUploadsGuard)
  @Post('/quote-cards')
  async quoteCard(@GetOrgFromRequest() org: Organization, @Body() body: QuoteCardDto) {
    const r = await this._renditions.quoteCardToMedia(org.id, body.text, body.platform, body.format);
    if (r.status !== 'ready') throw new HttpException({ message: r.issues.map((i) => i.message).join(' '), issues: r.issues }, 422);
    return { media: r.media, changes: r.changes, issues: r.issues };
  }
}
