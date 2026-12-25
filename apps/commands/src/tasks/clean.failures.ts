import { Command, Option } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { ErrorsService } from '@gitroom/nestjs-libraries/database/prisma/errors/errors.service';

// PostOnce (D-169): records of failed posts that still hold a channel login.
// Prints a count only; changes nothing without --apply.
@Injectable()
export class CleanFailures {
  constructor(private _errorsService: ErrorsService) {}
  @Command({
    command: 'postonce:clean-failure-records',
    describe:
      'Count failure records that still hold a channel login; --apply empties them',
  })
  async clean(
    @Option({ name: 'apply', type: 'boolean', default: false })
    apply: boolean
  ) {
    console.log(
      `Failure records holding a login: ${await this._errorsService.countWithLogin()}`
    );
    if (!apply) {
      console.log('Dry run: nothing was changed. Add --apply to empty them.');
      return true;
    }
    const { count } = await this._errorsService.emptyWithLogin();
    console.log(`Emptied: ${count}`);
    return true;
  }
}
