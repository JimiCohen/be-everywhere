import { Injectable } from '@nestjs/common';
import { chunk } from 'lodash';
import { TemporalService } from 'nestjs-temporal-core';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { StoredFilesService } from '../storage/stored-files.service';
import { AccountEraseRepository } from './account-erase.repository';

/** Deleting an account erases its workspaces (D-168). Run again after a failure, it goes on where it stopped. */
@Injectable()
export class AccountEraseService {
  private _storage = UploadFactory.createStorage();
  constructor(
    private _repository: AccountEraseRepository,
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _storedFiles: StoredFilesService,
    private _temporalService: TemporalService,
  ) {}

  async eraseWorkspace(organizationId: string) {
    // Before anything is changed: local files are only on the web machine, and
    // on another one each of them would look as if it was gone already (D-176)
    if (!this._storage.isReachable() && (await this._storedFiles.onlyOf(organizationId)).length) {
      throw new Error('The uploaded files are not on this machine. Run this on the web machine.');
    }

    await this._repository.closeWaitingTargets(organizationId);

    // a waiting job holds the text of its post until the post is due
    await this.stopJobs(organizationId);

    // the platform is asked to end our access, as when a channel is removed (D-158).
    // A channel removed before that release still has its renewal job (D-176)
    for (const { id, deletedAt } of await this._repository.getChannels(organizationId)) {
      if (deletedAt) await this._refreshIntegrationService.stopRefreshWorkflow(id);
      else await this._integrationService.deleteChannel(organizationId, id);
    }

    // the files first: their names are only in the rows, so the rows stay
    // while a file is left
    let left = 0;
    for (const file of await this._storedFiles.onlyOf(organizationId)) {
      try {
        await this._storage.removeFile(file);
      } catch (err) {
        if ((err as { code?: string })?.code !== 'ENOENT') {
          left++;
          console.error(`Could not remove a file of the deleted workspace ${organizationId}: ${file.split('/').pop()}`);
        }
      }
    }

    if (left) {
      throw new Error(`${left} files of the deleted workspace ${organizationId} are left. Delete it again.`);
    }

    await this._repository.eraseWorkspace(organizationId);
  }

  eraseUser(userId: string) {
    return this._repository.eraseUser(userId);
  }

  getAccounts(email: string) {
    return this._repository.getAccounts(email);
  }

  /** Also used when a workspace is suspended (D-194). */
  async stopJobs(organizationId: string) {
    await this._integrationService.changeActiveCron(organizationId);
    try {
      const client = this._temporalService.client.getRawClient();
      const jobs = client?.workflow.list({ query: `organizationId="${organizationId}" AND ExecutionStatus="Running"` });
      for await (const { workflowId } of jobs || []) {
        try {
          await client?.workflow.getHandle(workflowId).terminate();
        } catch {
          // it ended by itself in the meantime
        }
      }
    } catch {
      console.error(`Could not stop the waiting jobs of the deleted workspace ${organizationId}`);
    }
    // the job of a repeating post names only the post (D-176)
    for (const posts of chunk(await this._repository.getPostsWithJobs(organizationId), 100)) {
      await this._postsService.stopPostJobs(posts.map(({ id }) => id));
    }
  }
}
