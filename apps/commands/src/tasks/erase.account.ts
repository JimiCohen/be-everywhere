import { Command, Option, Positional } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { AccountEraseService } from '@gitroom/nestjs-libraries/postonce/account/account-erase.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';

// PostOnce (D-168): for a person who asks us to erase their data and cannot
// use Delete Account, or whose account was deleted before it erased anything.
// Prints counts only; changes nothing without --apply.
@Injectable()
export class EraseAccount {
  constructor(
    private _accountErase: AccountEraseService,
    private _usersService: UsersService
  ) {}
  @Command({
    command: 'postonce:erase-account <email>',
    describe:
      'Count the accounts of an email address, deleted ones included; --apply erases them',
  })
  async erase(
    @Positional({ name: 'email', type: 'string' })
    email: string,
    @Option({ name: 'apply', type: 'boolean', default: false })
    apply: boolean
  ) {
    const accounts = await this._accountErase.getAccounts(email);
    const workspaces = accounts.flatMap((account) => account.workspaces);
    console.log(
      `Accounts: ${accounts.length} (${
        accounts.filter((account) => account.deleted).length
      } deleted before). Workspaces to erase: ${
        workspaces.length
      }. Other people who lose access: ${accounts.reduce(
        (sum, account) => sum + account.otherMembers,
        0
      )}`
    );

    if (!apply) {
      console.log('Dry run: nothing was changed. Add --apply to erase them.');
      return true;
    }

    // Delete Account cancels a subscription first, this command does not
    if (process.env.STRIPE_SECRET_KEY) {
      throw new Error('Billing is on: cancel the subscription, then use Delete Account');
    }

    for (const account of accounts) {
      // Delete Account no longer sees the workspaces of one deleted before
      for (const workspace of account.deleted ? account.workspaces : []) {
        await this._accountErase.eraseWorkspace(workspace);
      }
      await this._usersService.deleteAccount(account.id);
    }
    console.log('Erased.');
    return true;
  }
}
