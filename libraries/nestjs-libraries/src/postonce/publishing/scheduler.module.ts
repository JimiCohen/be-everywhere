import { Global, Module } from '@nestjs/common';
import { AlertSendersService } from '../alerts/alert-senders.service';
import { AlertsRepository } from '../alerts/alerts.repository';
import { ConnectionsRepository } from '../connections/connections.repository';
import { ConnectionsService } from '../connections/connections.service';
import { PreflightChecksService } from './preflight-checks.service';
import { PreflightRepository } from './preflight.repository';
import { PublishingRepository } from './publishing.repository';
import { PostOnceAdapters, PostOnceSchedulerService } from './scheduler.service';
import { UpstreamGatewayService } from './adapters/upstream.gateway';
import { ComposeRepository } from '../composer/compose.repository';
import { DraftRepository } from '../composer/draft.repository';
import { DraftService } from '../composer/draft.service';
import { ScheduleRepository } from '../composer/schedule.repository';
import { ScheduleService } from '../composer/schedule.service';
import { VoiceProfileRepository } from '../voice/voice-profile.repository';
import { VoiceProfileService } from '../voice/voice-profile.service';
import { HandleMapRepository } from '../handles/handle-map.repository';
import { HandleMapService } from '../handles/handle-map.service';

/** PostOnce scheduler (Phase 4) and schedule flow (Phase 5) with the workspace voice profile and handle map (Phase 2b). Imported by the backend (Failure centre, watchdog) and the orchestrator (activities). */
@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [
    PublishingRepository,
    PreflightRepository,
    PreflightChecksService,
    AlertsRepository,
    AlertSendersService,
    ConnectionsRepository,
    ConnectionsService,
    UpstreamGatewayService,
    PostOnceAdapters,
    PostOnceSchedulerService,
    ComposeRepository,
    ScheduleRepository,
    ScheduleService,
    DraftRepository,
    DraftService,
    VoiceProfileRepository,
    VoiceProfileService,
    HandleMapRepository,
    HandleMapService,
  ],
  get exports() {
    return this.providers;
  },
})
export class PostOnceSchedulerModule {}
