import { Command, Positional } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { printResetLink } from '@gitroom/nestjs-libraries/postonce/auth/reset-link';

// PostOnce (D-197): for a person who is locked out while the site cannot
// send email. Prints the link on the operator's screen only; changes nothing.
@Injectable()
export class ResetLink {
  constructor(private _usersService: UsersService) {}
  @Command({
    command: 'postonce:reset-link <email>',
    describe: 'Print a 20 minute password reset link for an address',
  })
  async link(
    @Positional({ name: 'email', type: 'string' })
    email: string
  ) {
    await printResetLink(email, {
      find: (address) => this._usersService.getUserByEmail(address),
      sign: (value, options) => AuthChecker.signJWT(value, options),
      env: process.env,
      print: (line) => console.log(line),
    });
    return true;
  }
}
