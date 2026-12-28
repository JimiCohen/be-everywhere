import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { WorkspaceLimitsService } from './workspace-limits.service';

/** Route guard for every route that stores a file for a workspace (D-193). It runs before the file is read. */
@Injectable()
export class WorkspaceUploadsGuard implements CanActivate {
  constructor(private _limits: WorkspaceLimitsService) {}

  canActivate(context: ExecutionContext): boolean {
    const org = context.switchToHttp().getRequest().org;
    // no workspace on the request means the route is not one of ours to cap; its own sign-in check refuses it
    if (org?.id) this._limits.mayUpload(org.id);
    return true;
  }
}
