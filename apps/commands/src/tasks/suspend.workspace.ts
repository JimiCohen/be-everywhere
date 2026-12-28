import { Command, Option, Positional } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { suspendWorkspace } from '@gitroom/nestjs-libraries/postonce/account/suspension';
import { SuspensionService } from '@gitroom/nestjs-libraries/postonce/account/suspension.service';
import { AccountEraseService } from '@gitroom/nestjs-libraries/postonce/account/account-erase.service';

// PostOnce (D-194): stops a workspace: sign-in, API keys, publishing and token
// renewal. Prints what it would do; changes nothing without --apply.
@Injectable()
export class SuspendWorkspace {
  constructor(
    private _suspension: SuspensionService,
    private _erase: AccountEraseService
  ) {}
  @Command({
    command: 'postonce:suspend-workspace <id>',
    describe:
      'Suspend a workspace by its ID (--reason "..."), or restore it with --undo; --apply does it',
  })
  async suspend(
    @Positional({ name: 'id', type: 'string' })
    id: string,
    @Option({ name: 'apply', type: 'boolean', default: false })
    apply: boolean,
    @Option({ name: 'undo', type: 'boolean', default: false })
    undo: boolean,
    @Option({ name: 'reason', type: 'string', default: '' })
    reason: string
  ) {
    await suspendWorkspace({
      apply,
      undo,
      reason,
      isOwners: !!id && id === process.env.POSTONCE_OWNER_WORKSPACE_ID?.trim(),
      find: () => this._suspension.find(id),
      suspend: async (why) => {
        const held = await this._suspension.suspend(id, why);
        await this._erase.stopJobs(id);
        return held;
      },
      restore: () => this._suspension.restore(id),
      print: (line) => console.log(line),
    });
    return true;
  }
}
