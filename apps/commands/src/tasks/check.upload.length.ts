import { Command } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { DirectUploadService } from '@gitroom/nestjs-libraries/postonce/storage/direct-upload.service';

// PostOnce (D-232): asks the real bucket whether it refuses a part of another
// length than the signed one. Makes no file and removes what it began.
@Injectable()
export class CheckUploadLength {
  constructor(private _directUploads: DirectUploadService) {}
  @Command({
    command: 'postonce:check-upload-length',
    describe:
      'See whether the bucket refuses a part that is longer or shorter than announced; leaves nothing behind',
  })
  async check() {
    process.exitCode = (await this._directUploads.checkLength((line) =>
      console.log(line)
    ))
      ? 0
      : 1;
    return true;
  }
}
