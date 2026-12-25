import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { ApplicationFailure } from '@temporalio/common';
import { withHeartbeat } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import { MediaUnavailableError, RenditionService } from '@gitroom/nestjs-libraries/postonce/media/rendition.service';
import type {
  PostOnceDocumentArgs,
  PostOnceMediaJobResult,
  PostOnceRenditionsArgs,
} from '@gitroom/nestjs-libraries/postonce/media/workflow-args';

/**
 * PostOnce media activities. Media arrives as IDs; the activity reads the file from storage itself
 * and reports statuses only, never file contents (AR-4.7). Progress is written to the rendition rows.
 * Parameters are frozen: a change means a new activity and a new workflow version.
 */
@Injectable()
@Activity()
export class PostOnceMediaActivity {
  constructor(private _renditions: RenditionService) {}

  @ActivityMethod()
  async postonceRenditions(args: PostOnceRenditionsArgs): Promise<PostOnceMediaJobResult> {
    const results = await permanent(() => withHeartbeat(() => this._renditions.buildFromMedia(args.organizationId, args.mediaId, args.targets)));
    return {
      items: results.map((r, i) => ({
        platform: args.targets[i].platform,
        format: args.targets[i].format,
        part: args.targets[i].part ?? 0,
        status: r.status,
        ...(r.status === 'ready' ? {} : { message: r.issues.map((x) => x.message).join(' ') }),
      })),
    };
  }

  @ActivityMethod()
  async postonceDocument(args: PostOnceDocumentArgs): Promise<PostOnceMediaJobResult> {
    const r = await withHeartbeat(() => this._renditions.buildDocument(args.organizationId, args.mediaIds, args.platform, args.format));
    return {
      items: [{ platform: args.platform, format: args.format, part: 0, status: r.status, ...(r.status === 'ready' ? {} : { message: r.issues.map((x) => x.message).join(' ') }) }],
    };
  }
}

/** A file that cannot be read stays unreadable: fail at once instead of retrying. */
async function permanent<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof MediaUnavailableError) throw ApplicationFailure.nonRetryable(e.message, e.name);
    throw e;
  }
}
