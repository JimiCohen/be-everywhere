import { proxyActivities } from '@temporalio/workflow';
import type { PostOnceActivity } from '@gitroom/orchestrator/activities/postonce.activity';
import {
  PUBLISH_ACTIVITY_TIMEOUT,
  type PostOncePublishWorkflowArgs,
} from '@gitroom/nestjs-libraries/postonce/publishing/workflow-args';

/**
 * Publishes one PostOnce target (AR-2.3, AR-2.10). Postgres decides: the
 * activity claims the target in a transaction first and does nothing if
 * another worker holds it. The publish activity is never retried by Temporal
 * (upstream rule: never auto-retry a mutation); retries and lease recovery are
 * decided by the reconciler from the attempt log. IDs only (AR-8.7).
 */
export async function postoncePublishWorkflowV1(args: PostOncePublishWorkflowArgs) {
  const { postoncePublish } = proxyActivities<PostOnceActivity>({
    startToCloseTimeout: PUBLISH_ACTIVITY_TIMEOUT,
    taskQueue: args.taskQueue,
    retry: { maximumAttempts: 1 },
  });
  const { postonceVerify } = proxyActivities<PostOnceActivity>({
    startToCloseTimeout: '2 minutes',
    taskQueue: args.taskQueue,
    retry: { maximumAttempts: 3, backoffCoefficient: 2, initialInterval: '30 seconds' },
  });

  const result = await postoncePublish({ targetId: args.targetId });
  if (result.status === 'published' || result.status === 'processing') {
    // first look for the live permalink; the reconciler keeps checking until the window ends
    await postonceVerify({ targetId: args.targetId });
  }
  return result;
}
