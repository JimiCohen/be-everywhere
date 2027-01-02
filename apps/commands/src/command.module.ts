import { Module } from '@nestjs/common';
import { CommandModule as ExternalCommandModule } from 'nestjs-command';
import { DatabaseModule } from '@gitroom/nestjs-libraries/database/prisma/database.module';
import { RefreshTokens } from './tasks/refresh.tokens';
import { ConfigurationTask } from './tasks/configuration';
import { WipeDisconnected } from './tasks/wipe.disconnected';
import { CleanFailures } from './tasks/clean.failures';
import { EraseAccount } from './tasks/erase.account';
import { SuspendWorkspace } from './tasks/suspend.workspace';
import { InvitationLinks } from './tasks/invitation.links';
import { ReviewAccount } from './tasks/review.account';
import { ResetLink } from './tasks/reset.link';
import { MoveFiles } from './tasks/move.files';
import { CheckUploadLength } from './tasks/check.upload.length';
import { getTemporalModule } from '@gitroom/nestjs-libraries/temporal/temporal.module';

@Module({
  // the database services ask for Temporal, as in the backend
  imports: [ExternalCommandModule, DatabaseModule, getTemporalModule(false)],
  controllers: [],
  providers: [
    RefreshTokens,
    ConfigurationTask,
    WipeDisconnected,
    EraseAccount,
    CleanFailures,
    SuspendWorkspace,
    InvitationLinks,
    ResetLink,
    ReviewAccount,
    MoveFiles,
    CheckUploadLength,
  ],
  get exports() {
    return [...this.imports, ...this.providers];
  },
})
export class CommandModule {}
