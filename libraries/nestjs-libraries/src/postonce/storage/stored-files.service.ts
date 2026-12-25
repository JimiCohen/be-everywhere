import { Injectable } from '@nestjs/common';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { StoredFilesRepository } from './stored-files.repository';

/** Which stored files are in use, and removes one that nothing shows any more (D-176). */
@Injectable()
export class StoredFilesService {
  private _storage = UploadFactory.createStorage();
  constructor(private _repository: StoredFilesRepository) {}

  /** Every stored file of the workspace, without those another workspace shows too. */
  async onlyOf(organizationId: string) {
    const own = [...new Set(await this._repository.named({ organizationId }))].filter((path) => this._storage.isStoredUrl(path));
    const elsewhere = new Set(own.length ? await this._repository.named({ organizationId: { not: organizationId } }, own) : []);
    return own.filter((path) => !elsewhere.has(path));
  }

  /**
   * For files a row named until now: call it after the row was written. One that a row of any workspace still
   * names stays, and so does every one when that cannot be asked. Never fails the work it belongs to.
   */
  async removeUnused(paths: (string | null | undefined)[]) {
    const ours = [...new Set(paths)].filter((path): path is string => !!path && this._storage.isStoredUrl(path));
    if (!ours.length) return;
    try {
      const named = new Set(await this._repository.named({}, ours));
      for (const path of ours.filter((path) => !named.has(path))) await this._storage.removeFile(path);
    } catch (err) {
      console.error(`Could not remove a replaced file: ${(err as { code?: string })?.code || 'error'}`);
    }
  }
}
