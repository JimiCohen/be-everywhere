import { Command, Option, Positional } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { makeReviewAccount } from '@gitroom/nestjs-libraries/postonce/account/review-account';
import { ReviewAccountService } from '@gitroom/nestjs-libraries/postonce/account/review-account.service';

// PostOnce (D-208): the account a platform's reviewer signs in with. Prints
// what it would do; changes nothing without --apply.
@Injectable()
export class ReviewAccount {
  constructor(
    private _usersService: UsersService,
    private _review: ReviewAccountService
  ) {}
  @Command({
    command: 'postonce:review-account <address>',
    describe:
      'Make the account a platform reviewer signs in with, shut until its setting is in place; --apply does it',
  })
  async make(
    @Positional({ name: 'address', type: 'string' })
    address: string,
    @Option({ name: 'apply', type: 'boolean', default: false })
    apply: boolean
  ) {
    await makeReviewAccount({
      address,
      apply,
      hasAccount: (email) => this._usersService.addressHasAccount(email),
      other: () => this._review.other(),
      create: (account) =>
        this._review.create({
          ...account,
          // known to nobody: the way in is postonce:reset-link
          passwordHash: AuthChecker.hashPassword(
            randomBytes(32).toString('hex')
          ),
        }),
      print: (line) => console.log(line),
    });
    return true;
  }
}
