import { Global, Module } from '@nestjs/common';
import { CaptionBriefRepository } from '../captions/brief-cache.repository';
import { GoldenRunService } from '../captions/golden/golden-run.service';
import { GoldenScoreRepository } from '../captions/golden/golden-score.repository';
import { CaptionLlm } from '../captions/llm/caption-llm.service';
import { BestPostsService } from './best.service';
import { ComposeService } from './compose.service';

/** PostOnce compose flow (Phase 2b): adapted captions, brief cache and the golden-set runner. Imported by the backend. Its repository comes from the scheduler module, which Schedule needs in the orchestrator too. */
@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [
    CaptionLlm,
    CaptionBriefRepository,
    ComposeService,
    BestPostsService,
    GoldenScoreRepository,
    GoldenRunService,
  ],
  get exports() {
    return this.providers;
  },
})
export class PostOnceComposeModule {}
