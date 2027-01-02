import { HttpException, Injectable } from '@nestjs/common';
import { TypedSearchAttributes } from '@temporalio/common';
import { organizationId as organizationIdAttribute } from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { createHash } from 'crypto';
import { TemporalService } from 'nestjs-temporal-core';
import { filesOff } from '../composer/media.pick';
import { NO_REMAKE, STORAGE_FULL } from '../account/workspace-limits';
import { WorkspaceLimitsService } from '../account/workspace-limits.service';
import type { RenditionTarget } from './rendition.service';
import { RenditionRepository } from './rendition.repository';
import { assertSmallPayload, PostOnceDocumentArgs, PostOnceRenditionsArgs } from './workflow-args';

/**
 * Starts rendition work as Temporal workflows (renditions run as background jobs, with progress on the
 * rendition rows). Only IDs and small settings go into the workflow (AR-4.7). The same request twice
 * joins the running workflow instead of starting a second one.
 */
@Injectable()
export class RenditionJobsService {
  constructor(
    private _temporal: TemporalService,
    private _repo: RenditionRepository,
    private _limits: WorkspaceLimitsService,
  ) {}

  async renditions(organizationId: string, mediaId: string, targets: RenditionTarget[]) {
    if (!(await this._repo.mediaForBuild(organizationId, mediaId))) throw new HttpException('Media not found in this organization.', 404);
    // D-208: said here at once; the worker asks again for each version it makes
    const room = await this._limits.roomForVersions(organizationId);
    if (room && targets.some((t) => t.replace)) throw new HttpException(NO_REMAKE, 403);
    if (room && (room.versions < targets.length || room.bytes <= 0)) throw new HttpException(STORAGE_FULL, 403);
    const args: PostOnceRenditionsArgs = { organizationId, mediaId, targets };
    return this.start('postonceRenditionsWorkflowV1', `postonce_renditions_${hash([organizationId, mediaId, targets])}`, args);
  }

  async document(organizationId: string, mediaIds: string[], platform: string, format: string) {
    for (const id of mediaIds) if (!(await this._repo.mediaForBuild(organizationId, id))) throw new HttpException('Media not found in this organization.', 404);
    const args: PostOnceDocumentArgs = { organizationId, mediaIds, platform, format };
    return this.start('postonceDocumentWorkflowV1', `postonce_document_${hash([organizationId, mediaIds, platform, format])}`, args);
  }

  list(organizationId: string, mediaId: string) {
    return this._repo.listForMedia(organizationId, mediaId);
  }

  private async start(workflow: string, workflowId: string, args: PostOnceRenditionsArgs | PostOnceDocumentArgs) {
    const off = filesOff(process.env);
    if (off) throw new HttpException(off, 409);
    try {
      assertSmallPayload(args);
    } catch (e) {
      throw new HttpException((e as Error).message, 413);
    }
    const client = this._temporal.client.getRawClient();
    if (!client) throw new HttpException('The job service is not reachable, so nothing was started.', 503);
    try {
      await client.workflow.start(workflow, {
        workflowId,
        taskQueue: 'main',
        workflowIdConflictPolicy: 'USE_EXISTING',
        args: [args],
        typedSearchAttributes: new TypedSearchAttributes([{ key: organizationIdAttribute, value: args.organizationId }]),
      });
    } catch (e) {
      throw new HttpException('The job service did not accept the job, so nothing was started.', 503);
    }
    return { workflowId };
  }
}

const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);
