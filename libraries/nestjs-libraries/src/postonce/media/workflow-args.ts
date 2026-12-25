import type { RenditionTarget } from './rendition.service';

/**
 * Arguments and results of the PostOnce media workflows and activities. Media travels by ID only,
 * never as bytes or base64 (AR-4.7); the activity loads the file from storage itself. These shapes are
 * frozen once on main: a change means a new activity and a new workflow version (upstream rule).
 */

/** Renditions run on their own task queue, so long transcodes never hold up publishing on `main`. */
export const MEDIA_TASK_QUEUE = 'postonce-media';
/** One transcode at a time per worker: FFmpeg uses every core it gets. A choice, not a platform limit. */
export const MEDIA_WORKER_CONCURRENCY = 1;
/** Longer than a full build: one FFmpeg run may take up to 30 minutes and a job has several targets. */
export const MEDIA_ACTIVITY_TIMEOUT = '3 hours';
/** The activities heartbeat every 15 s; silence this long means the worker is gone. */
export const MEDIA_HEARTBEAT_TIMEOUT = '2 minutes';
/** Upper bound for a workflow payload: anything bigger means bytes are travelling where IDs should (AR-4.7). */
export const MAX_MEDIA_PAYLOAD_BYTES = 64 * 1024;

export interface PostOnceRenditionsArgs {
  organizationId: string;
  mediaId: string;
  targets: RenditionTarget[];
}

export interface PostOnceDocumentArgs {
  organizationId: string;
  /** pictures in page order */
  mediaIds: string[];
  platform: string;
  format: string;
}

/** What a finished job reports: statuses and IDs, never file contents. */
export interface PostOnceMediaJobResult {
  items: { platform: string; format: string; part: number; status: string; message?: string }[];
}

/** AR-4.7: refuses a payload that could only be this big if it carried file contents. */
export function assertSmallPayload(args: unknown) {
  const bytes = Buffer.byteLength(JSON.stringify(args));
  if (bytes > MAX_MEDIA_PAYLOAD_BYTES) throw new Error(`A media job payload of ${bytes} bytes is too big: send media IDs, not files.`);
}
