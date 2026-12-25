import { proxyActivities } from '@temporalio/workflow';
import type { PostOnceMediaActivity } from '@gitroom/orchestrator/activities/postonce-media.activity';
import {
  MEDIA_ACTIVITY_TIMEOUT,
  MEDIA_HEARTBEAT_TIMEOUT,
  MEDIA_TASK_QUEUE,
  type PostOnceDocumentArgs,
  type PostOnceRenditionsArgs,
} from '@gitroom/nestjs-libraries/postonce/media/workflow-args';

// Builds run on their own queue so long transcodes never hold up publishing. The activities
// heartbeat every 15 s from their first line, so a dead worker shows within the heartbeat timeout
// instead of the full time budget. A retry is safe: a finished rendition is reused, and one still
// held by a running build is refused, not built twice. Unreadable media is not retried.
const { postonceRenditions, postonceDocument } = proxyActivities<PostOnceMediaActivity>({
  startToCloseTimeout: MEDIA_ACTIVITY_TIMEOUT,
  heartbeatTimeout: MEDIA_HEARTBEAT_TIMEOUT,
  taskQueue: MEDIA_TASK_QUEUE,
  retry: { maximumAttempts: 3, backoffCoefficient: 2, initialInterval: '30 seconds', maximumInterval: '5 minutes', nonRetryableErrorTypes: ['MediaUnavailableError'] },
});

/** Renditions of one media file for several platform formats. IDs only (AR-4.7). */
export async function postonceRenditionsWorkflowV1(args: PostOnceRenditionsArgs) {
  return postonceRenditions(args);
}

/** A PDF document carousel from several pictures (AR-4.11). IDs only (AR-4.7). */
export async function postonceDocumentWorkflowV1(args: PostOnceDocumentArgs) {
  return postonceDocument(args);
}
