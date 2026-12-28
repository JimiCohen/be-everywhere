import { Command } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { printInvitationLinks } from '@gitroom/nestjs-libraries/postonce/auth/invitation-link';

// PostOnce (D-196): prints the personal invitation link of every listed
// address, on the operator's screen only. Changes nothing.
@Injectable()
export class InvitationLinks {
  @Command({
    command: 'postonce:invitation-links',
    describe: 'Print the personal sign-up link of every invited address',
  })
  async links() {
    printInvitationLinks(process.env, (line) => console.log(line));
    return true;
  }
}
