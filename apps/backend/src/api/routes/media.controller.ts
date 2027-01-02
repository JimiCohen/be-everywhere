import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  Stores,
  WorkspaceUploadsGuard,
} from '@gitroom/nestjs-libraries/postonce/account/workspace-uploads.guard';
import { DirectUploadService } from '@gitroom/nestjs-libraries/postonce/storage/direct-upload.service';
import { StoredFilesService } from '@gitroom/nestjs-libraries/postonce/storage/stored-files.service';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Organization } from '@prisma/client';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { ApiTags } from '@nestjs/swagger';
import handleR2Upload from '@gitroom/nestjs-libraries/upload/r2.uploader';
import { FileInterceptor } from '@nestjs/platform-express';
import { streamUploadOptions } from '@gitroom/nestjs-libraries/upload/multer.stream.engine';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';
import { VideoDto } from '@gitroom/nestjs-libraries/dtos/videos/video.dto';
import { VideoFunctionDto } from '@gitroom/nestjs-libraries/dtos/videos/video.function.dto';

@ApiTags('Media')
@Controller('/media')
export class MediaController {
  private storage = UploadFactory.createStorage();
  constructor(
    private _mediaService: MediaService,
    private _subscriptionService: SubscriptionService,
    private _directUploads: DirectUploadService,
    private _storedFiles: StoredFilesService
  ) {}

  @Delete('/:id')
  deleteMedia(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._mediaService.deleteMedia(org.id, id);
  }

  @UseGuards(WorkspaceUploadsGuard)
  @Post('/generate-video')
  generateVideo(
    @GetOrgFromRequest() org: Organization,
    @Body() body: VideoDto
  ) {
    console.log('hello');
    return this._mediaService.generateVideo(org, body);
  }

  @UseGuards(WorkspaceUploadsGuard)
  @Post('/generate-image')
  async generateImage(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Body('prompt') prompt: string,
    isPicturePrompt = false
  ) {
    const total = await this._subscriptionService.checkCredits(org);
    if (process.env.STRIPE_PUBLISHABLE_KEY && total.credits <= 0) {
      return false;
    }

    try {
      const image = await this._mediaService.generateImage(
        prompt,
        org,
        isPicturePrompt
      );

      // only the design editor calls this route directly, and it keeps the
      // image on its canvas until the design is saved
      if (!isPicturePrompt) {
        await this._subscriptionService.setCreditSource(
          org.id,
          image.creditId,
          'design_editor'
        );
      }

      return {
        output: 'data:image/png;base64,' + image.output,
        creditId: image.creditId,
      };
    } catch (err) {
      // the last credit went to a request that was running at the same moment
      if (err instanceof HttpException && err.getStatus() === 402) {
        return false;
      }
      throw err;
    }
  }

  @UseGuards(WorkspaceUploadsGuard)
  @Post('/generate-image-with-prompt')
  async generateImageFromText(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Body('prompt') prompt: string
  ) {
    const image = await this.generateImage(org, req, prompt, true);
    if (!image) {
      return false;
    }

    const file = await this.storage.uploadSimple(image.output);

    const media = await this._mediaService.saveFile(
      org.id,
      file.split('/').pop(),
      file
    );
    await this._subscriptionService.linkCreditsToMedia(
      org.id,
      [image.creditId],
      media.id
    );

    return media;
  }

  @UseGuards(WorkspaceUploadsGuard)
  @Stores('measured')
  @Post('/upload-server')
  @UseInterceptors(FileInterceptor('file', streamUploadOptions()))
  async uploadServer(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile() file: Express.Multer.File
  ) {
    if (!file) {
      throw new BadRequestException('No file provided');
    }
    return this._mediaService.saveFile(
      org.id,
      file.filename,
      file.path,
      file.originalname,
      file.size
    );
  }

  @UseGuards(WorkspaceUploadsGuard)
  @Post('/save-media')
  async saveMedia(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Body('name') name: string,
    @Body('originalName') originalName: string
  ) {
    if (!name) {
      return false;
    }

    // the uploader only sends the bare object name the bucket upload returned,
    // anything else would make the stored path point outside the bucket
    if (
      !process.env.CLOUDFLARE_BUCKET_URL ||
      typeof name !== 'string' ||
      /[\\/]/.test(name) ||
      name === '.' ||
      name === '..'
    ) {
      throw new BadRequestException('Invalid file name');
    }

    return this._mediaService.saveFile(
      org.id,
      name,
      process.env.CLOUDFLARE_BUCKET_URL + '/' + name,
      originalName || undefined
    );
  }

  @Post('/information')
  saveMediaInformation(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SaveMediaInformationDto
  ) {
    return this._mediaService.saveMediaInformation(org.id, body);
  }

  @UseGuards(WorkspaceUploadsGuard)
  @Stores('measured')
  @Post('/upload-simple')
  @UseInterceptors(FileInterceptor('file', streamUploadOptions()))
  async uploadSimple(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile('file') file: Express.Multer.File,
    @Body('preventSave') preventSave: string = 'false',
    @Body('creditIds') creditIds?: string
  ) {
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    if (preventSave === 'true') {
      await this._mediaService.saveHiddenFile(
        org.id,
        file.filename,
        file.path,
        file.size
      );
      return { path: file.path };
    }

    const media = await this._mediaService.saveFile(
      org.id,
      file.filename,
      file.path,
      file.originalname,
      file.size
    );

    // the AI images the design editor generated and kept in this design
    if (creditIds) {
      await this._subscriptionService.linkCreditsToMedia(
        org.id,
        creditIds.split(','),
        media.id
      );
    }

    return media;
  }

  @UseGuards(WorkspaceUploadsGuard)
  @Stores('direct')
  @Post('/:endpoint')
  async uploadFile(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Res() res: Response,
    @Param('endpoint') endpoint: string
  ) {
    // PostOnce (D-230): room in the workspace's quota, held during this step
    const done = await this._directUploads.start(org.id, endpoint, req.body);
    try {
      const upload = await handleR2Upload(endpoint, req, res);
      // a rejected or failed completion has already answered with its own status
      if (endpoint !== 'complete-multipart-upload' || res.headersSent) {
        if (
          endpoint === 'complete-multipart-upload' &&
          res.statusCode === 500
        ) {
          await this._directUploads.failed(req.body.key);
        }
        return upload;
      }

      // @ts-ignore
      const { Location: location, size } = upload;
      const name = location.split('/').pop();
      const originalName = req.body?.file?.name;

      let saveFile;
      try {
        saveFile = await this._mediaService.saveUploadedFile(
          org.id,
          name,
          location,
          originalName || undefined,
          size
        );
      } catch (err) {
        // no row names the file, so nobody could ever find or remove it
        await this._storedFiles.removeUnused([location]);
        throw err;
      }

      res.status(200).json({ ...upload, saved: saveFile });
    } finally {
      done();
    }
  }

  @Get('/:id/status')
  getMediaStatus(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._mediaService.getMediaStatus(org.id, id);
  }

  @Get('/')
  getMedia(
    @GetOrgFromRequest() org: Organization,
    @Query('page') page: number,
    @Query('search') search?: string
  ) {
    return this._mediaService.getMedia(org.id, page, search);
  }

  @Get('/video-options')
  getVideos() {
    return this._mediaService.getVideoOptions();
  }

  @Post('/video/function')
  videoFunction(
    @Body() body: VideoFunctionDto
  ) {
    return this._mediaService.videoFunction(body.identifier, body.functionName, body.params);
  }

  @Get('/generate-video/:type/allowed')
  generateVideoAllowed(
    @GetOrgFromRequest() org: Organization,
    @Param('type') type: string
  ) {
    return this._mediaService.generateVideoAllowed(org, type);
  }
}
