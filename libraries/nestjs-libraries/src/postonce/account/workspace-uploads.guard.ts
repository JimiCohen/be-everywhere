import { CanActivate, ExecutionContext, HttpException, Injectable, SetMetadata } from '@nestjs/common';
import { fileSizeCap, fileTooBig } from './workspace-limits';
import { WorkspaceLimitsService } from './workspace-limits.service';

const STORES = 'postonce:stores';
/** What a form adds around its file. */
const FORM_ROOM = 64 * 1024;

/**
 * D-208: what a guarded route stores. `measured`: one file, its size capped while it streams in. `derived`:
 * a version of a file that was counted already. `direct`: a browser sends the file to the bucket, and the route asks
 * DirectUploadService about every step (D-230). A route that says nothing is shut for a workspace with a quota.
 */
export const Stores = (what: 'measured' | 'derived' | 'direct') => SetMetadata(STORES, what);

/** Route guard for every route that stores a file for a workspace (D-193). It runs before the file is read. */
@Injectable()
export class WorkspaceUploadsGuard implements CanActivate {
  constructor(private _limits: WorkspaceLimitsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const org = context.switchToHttp().getRequest().org;
    // no workspace on the request means the route is not one of ours to cap; its own sign-in check refuses it
    if (!org?.id) return true;
    const what = Reflect.getMetadata(STORES, context.getHandler());
    if (what === 'measured') {
      // said before the file is read, in plain words; what is announced can be wrong, so the stream is measured too
      const cap = fileSizeCap(org.id, process.env);
      if (Number(context.switchToHttp().getRequest().headers?.['content-length']) > cap + FORM_ROOM) throw new HttpException(fileTooBig(cap), 400);
      const response = context.switchToHttp().getResponse();
      const done = await this._limits.startUpload(org.id);
      // the sender left while the quota was read: 'close' was already said, so nothing would give the place back
      if (response.destroyed) {
        done();
        return false;
      }
      response.once('close', done);
    } else if (what === 'derived' || what === 'direct') this._limits.uploadsOn(org.id);
    else this._limits.mayStoreUnmeasured(org.id);
    return true;
  }
}
