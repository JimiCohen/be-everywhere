import { Injectable } from '@nestjs/common';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { LocalStorage } from '@gitroom/nestjs-libraries/upload/local.storage';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { StoredFilesRepository } from './stored-files.repository';

const nameOf = (path: string) => path.split('/').pop()!;

/** Which stored files are in use, and removes one that nothing shows any more (D-176). */
@Injectable()
export class StoredFilesService {
  private _storage = UploadFactory.createStorage();
  constructor(private _repository: StoredFilesRepository) {}

  /**
   * D-213: after the move to the bucket the disk still holds the files from before, open to whoever has the old
   * address. Null while the disk is the storage itself, and where there is no disk.
   */
  private disk() {
    const folder = process.env.UPLOAD_DIRECTORY;
    return folder && !(this._storage instanceof LocalStorage) && existsSync(folder) ? { folder, storage: new LocalStorage(folder) } : null;
  }

  /** The files of our storage among these addresses, by name, each with every address it has: the move keeps the name (D-212). */
  private files(paths: string[]) {
    const disk = this.disk();
    const files = new Map<string, Set<string>>();
    for (const path of paths) {
      if (this._storage.isStoredUrl(path) || disk?.storage.isStoredUrl(path)) files.set(nameOf(path), (files.get(nameOf(path)) ?? new Set()).add(path));
    }
    if (!disk || !files.size) return files;
    for (const [name, addresses] of files) if (this._storage.publicUrl) addresses.add(this._storage.publicUrl(name));
    // <year>/<month>/<day>/<name>, the only depth the disk storage writes at
    const inside = (folder: string) => readdirSync(folder, { withFileTypes: true });
    const folders = (at: string[]): string[][] => inside(join(disk.folder, ...at)).filter((entry) => entry.isDirectory()).map(({ name }) => [...at, name]);
    for (const day of folders([]).flatMap(folders).flatMap(folders)) {
      for (const { name } of inside(join(disk.folder, ...day))) files.get(name)?.add(`${process.env.FRONTEND_URL}/uploads/${day.join('/')}/${name}`);
    }
    return files;
  }

  /** False on a machine that cannot see a file it would have to remove: the disk is only on the web machine. */
  isReachable() {
    const elsewhere = !!process.env.UPLOAD_DIRECTORY && !['web', undefined].includes(process.env.FLY_PROCESS_GROUP);
    return this._storage.isReachable() && !elsewhere;
  }

  /** Every stored file of the workspace, by all of its addresses, without those another workspace shows too. */
  async onlyOf(organizationId: string) {
    const files = this.files(await this._repository.named({ organizationId }));
    const own = [...files.values()].flatMap((addresses) => [...addresses]);
    const elsewhere = new Set((own.length ? await this._repository.named({ organizationId: { not: organizationId } }, own) : []).map(nameOf));
    return own.filter((path) => !elsewhere.has(nameOf(path)));
  }

  /** Removes one file by its address, from the disk or from the bucket. One that is gone already is fine. */
  async remove(path: string) {
    const disk = this.disk();
    try {
      await (disk?.storage.isStoredUrl(path) ? disk.storage : this._storage).removeFile(path);
    } catch (err) {
      if ((err as { code?: string })?.code !== 'ENOENT') throw err;
    }
  }

  /** The files of our storage among these that no row of any workspace names, by every address they have. */
  async unused(paths: string[]) {
    const ours = [...this.files(paths).values()].flatMap((addresses) => [...addresses]);
    if (!ours.length) return [];
    const named = new Set((await this._repository.named({}, ours)).map(nameOf));
    return ours.filter((path) => !named.has(nameOf(path)));
  }

  /**
   * For files a row named until now: call it after the row was written. One that a row of any workspace still
   * names stays, and so does every one when that cannot be asked. Never fails the work it belongs to.
   */
  async removeUnused(paths: (string | null | undefined)[]) {
    try {
      for (const path of await this.unused(paths.filter((path): path is string => !!path))) await this.remove(path);
    } catch (err) {
      console.error(`Could not remove a replaced file: ${(err as { code?: string })?.code || 'error'}`);
    }
  }
}
