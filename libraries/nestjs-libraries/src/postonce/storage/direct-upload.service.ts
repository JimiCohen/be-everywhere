import { HttpException, Injectable } from '@nestjs/common';
import handleR2Upload, { abortUpload, filesSince, openUploads } from '@gitroom/nestjs-libraries/upload/r2.uploader';
import { fileSizeCap, fileTooBig } from '../account/workspace-limits';
import { WorkspaceLimitsService } from '../account/workspace-limits.service';
import { directSize } from './direct-upload';
import { StoredFilesService } from './stored-files.service';

/** An upload nobody finished is given up after a day; its parts cost storage until then. */
export const GIVE_UP_AFTER_MS = 24 * 3600_000;

/** How many files one question to the database names. */
const AT_ONCE = 50;

const addressOf = (key: unknown) => `${process.env.CLOUDFLARE_BUCKET_URL}/${key}`;

/** D-230: what protects the bucket when a browser sends a file straight to it. The names and lengths are in direct-upload.ts. */
@Injectable()
export class DirectUploadService {
  private _turns = new Map<string, Promise<void>>();

  constructor(
    private _limits: WorkspaceLimitsService,
    private _files: StoredFilesService,
  ) {}

  /**
   * Before a step: a workspace with a quota needs room to begin a file and to finish one. Every upload it has open in
   * the bucket counts with its announced length. The caller gives the place back after the step.
   * Its steps go one after the other, so a file that is finishing is not counted as open and as running (D-232). So do
   * two last steps of one file, for everybody: the second sees what the first wrote down.
   */
  async start(organizationId: string, endpoint: string, body: { size?: unknown; key?: unknown; uploadId?: unknown } | undefined): Promise<() => void> {
    const begins = endpoint === 'create-multipart-upload';
    if (!begins && endpoint !== 'complete-multipart-upload') return () => undefined;
    const cap = fileSizeCap(organizationId, process.env);
    if (begins && Number(body?.size) > cap) throw new HttpException(fileTooBig(cap), 400);
    const size = begins ? Number(body?.size) : directSize(organizationId, body?.key);
    // not a length, or not a file of this workspace: the step itself refuses it, in its own words
    if (!size || !(size > 0)) return () => undefined;
    // at the end only what is stored or running counts: what is merely open may never be finished
    const others = async () => !begins ? [] : (await openUploads()).filter((u) => u.key !== body?.key).flatMap((u) => directSize(organizationId, u.key) ?? []);
    const counted = this._limits.hasQuota(organizationId);
    const next = counted || !begins ? await this.turn(counted ? organizationId : String(body?.key)) : () => undefined;
    // a file sent through our own server at this moment may be counted twice for an instant
    const alone = !this._limits.isUploading(organizationId);
    try {
      if (!begins && !(await this._files.unused([addressOf(body?.key)])).length) throw new HttpException('This file is saved already.', 409);
      const done = await this._limits.startUpload(organizationId, size, others);
      return () => {
        done();
        next();
      };
    } catch (err) {
      // a file that finds no room at the end is not kept in parts either
      if (!begins && alone && err instanceof HttpException && err.getStatus() === 403) await abortUpload(String(body?.key), String(body?.uploadId)).catch(() => undefined);
      next();
      throw err;
    }
  }

  /** Waits until everybody before is done; the answer lets the next one in. */
  private async turn(name: string): Promise<() => void> {
    const before = this._turns.get(name);
    let free = () => {};
    const mine = new Promise<void>((resolve) => (free = resolve));
    this._turns.set(name, mine);
    await before;
    return () => {
      if (this._turns.get(name) === mine) this._turns.delete(name);
      free();
    };
  }

  /** D-232: the last step failed, and the bucket may have the file all the same. It is removed, unless a row names it. */
  async failed(key: unknown) {
    await this._files.removeUnused([addressOf(key)]);
  }

  /** Removes what was begun and never finished, from any workspace. The bucket does not do that itself. */
  async giveUpOld(now = new Date()): Promise<number> {
    if (process.env.STORAGE_PROVIDER !== 'cloudflare') return 0;
    const old = (await openUploads()).filter((u) => u.startedAt && now.getTime() - u.startedAt.getTime() > GIVE_UP_AFTER_MS);
    // one that cannot be removed does not keep the others
    const removed = await Promise.allSettled(old.map((upload) => abortUpload(upload.key, upload.uploadId)));
    const failed = removed.filter((r) => r.status === 'rejected').length;
    if (failed) console.error(`Could not remove ${failed} unfinished uploads`);
    return old.length - failed;
  }

  /**
   * D-232: how many files of the third day back no row names: the server stopped between the last step and the row.
   * A bucket may date a file by its first step, so a younger one could still be on its way. They are counted for a
   * person and not removed: a wrong answer here would cost somebody a file.
   */
  async withoutRow(now = new Date()): Promise<number> {
    if (process.env.STORAGE_PROVIDER !== 'cloudflare') return 0;
    const before = (days: number) => new Date(now.getTime() - days * GIVE_UP_AFTER_MS);
    const files = await filesSince(before(3), before(2));
    let found = 0;
    for (let at = 0; at < files.length; at += AT_ONCE) found += new Set((await this._files.unused(files.slice(at, at + AT_ONCE))).map((path) => path.split('/').pop())).size;
    if (found) console.error(`${found} files in the bucket have no row`);
    return found;
  }

  /**
   * D-232: asks the real bucket whether it takes a part of another length than the signed one, with our own steps and a
   * made-up upload that is never finished, so no file comes of it, and that is removed again. True when it refuses both.
   */
  async checkLength(print: (line: string) => void): Promise<boolean> {
    if (process.env.STORAGE_PROVIDER !== 'cloudflare') throw new Error('The files are not stored in a bucket here.');
    const step = async (endpoint: string, body: object) => {
      const res = { code: 0, body: undefined as unknown, status: (code: number) => ((res.code = code), res), json: (json: unknown) => ((res.body = json), res), end: () => res };
      await handleR2Upload(endpoint, { body, org: { id: 'postonce-upload-check' } } as never, res as never);
      if (res.code !== 200) throw new Error(`The bucket did not answer the step ${endpoint}.`);
      return res.body as { key: string; uploadId: string; url: string };
    };
    const made = await step('create-multipart-upload', { file: { name: 'check.mp4' }, size: 11, fileHash: 'check' });
    try {
      const { url } = await step('sign-part', { ...made, partNumber: '1' });
      const send = async (bytes: number) => (await fetch(url, { method: 'PUT', body: 'x'.repeat(bytes), signal: AbortSignal.timeout(30_000) })).status;
      const [longer, shorter, exact] = [await send(12), await send(10), await send(11)];
      print(`1 byte too long: ${longer}. 1 byte too short: ${shorter}. The right length: ${exact}.`);
      const refused = [longer, shorter].every((status) => status >= 400 && status < 500) && exact === 200;
      print(refused ? 'GOOD: the bucket takes only the signed length.' : 'NOT GOOD: the bucket did not answer 4xx, 4xx and 200.');
      return refused;
    } finally {
      await abortUpload(made.key, made.uploadId);
      const left = (await openUploads()).some((upload) => upload.key === made.key);
      print(left ? 'The made-up upload is STILL THERE. It is removed after a day.' : 'The made-up upload is removed. No file was made.');
    }
  }
}
