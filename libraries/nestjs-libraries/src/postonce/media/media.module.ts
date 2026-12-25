import { Global, Module } from '@nestjs/common';
import { RenditionJobsService } from './rendition.jobs';
import { RenditionRepository } from './rendition.repository';
import { RenditionService } from './rendition.service';

/** PostOnce media engine (Phase 3). Imported by the backend (routes, job start) and the orchestrator (activities). */
@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [RenditionRepository, RenditionService, RenditionJobsService],
  get exports() {
    return this.providers;
  },
})
export class PostOnceMediaModule {}
