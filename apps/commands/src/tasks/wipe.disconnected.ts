import { Command, Option } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { wipeDisconnected } from '@gitroom/nestjs-libraries/postonce/connections/disconnect';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';

// PostOnce (D-158): channels disconnected before disconnect wiped their
// credentials. Prints a count only; changes nothing without --apply.
@Injectable()
export class WipeDisconnected {
  constructor(private _integrationService: IntegrationService) {}
  @Command({
    command: 'postonce:wipe-disconnected',
    describe:
      'Count disconnected channels that still hold credentials; --apply wipes them',
  })
  async wipe(
    @Option({ name: 'apply', type: 'boolean', default: false })
    apply: boolean
  ) {
    await wipeDisconnected({
      apply,
      count: () => this._integrationService.countDisconnectedWithCredentials(),
      wipe: () => this._integrationService.wipeDisconnectedCredentials(),
      print: (line) => console.log(line),
    });
    return true;
  }
}
