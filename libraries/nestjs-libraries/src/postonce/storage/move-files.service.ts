import { Injectable } from '@nestjs/common';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { CloudflareStorage } from '@gitroom/nestjs-libraries/upload/cloudflare.storage';
import { moveFiles } from './move-files';
import { MoveFilesRepository } from './move-files.repository';

/** Moves the files of the disk to the bucket once the app stores new ones there (D-212). */
@Injectable()
export class MoveFilesService {
  constructor(private _repository: MoveFilesRepository) {}

  move(apply: boolean, print: (line: string) => void) {
    const storage = UploadFactory.createStorage();
    return moveFiles({
      apply,
      site: process.env.FRONTEND_URL || '',
      folder: process.env.UPLOAD_DIRECTORY || '',
      bucket: storage instanceof CloudflareStorage ? storage : null,
      rows: () => this._repository.rows(),
      replace: (row, text) => this._repository.replace(row, text),
      print,
    });
  }
}
