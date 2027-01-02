import { Command, Option } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { MoveFilesService } from '@gitroom/nestjs-libraries/postonce/storage/move-files.service';

// PostOnce (D-212): copies the files of the web machine's disk to the bucket
// and moves their addresses in the database. Prints what it would do; changes
// nothing without --apply, and never deletes a file.
@Injectable()
export class MoveFiles {
  constructor(private _moveFiles: MoveFilesService) {}
  @Command({
    command: 'postonce:move-files',
    describe:
      'Copy the uploaded files from the disk to the bucket and move their addresses; --apply does it',
  })
  async move(
    @Option({ name: 'apply', type: 'boolean', default: false })
    apply: boolean
  ) {
    await this._moveFiles.move(apply, (line) => console.log(line));
    return true;
  }
}
