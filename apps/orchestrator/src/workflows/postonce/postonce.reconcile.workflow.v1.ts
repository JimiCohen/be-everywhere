import { ApplicationFailure, log, proxyActivities, startChild } from '@temporalio/workflow';
import type { PostOnceActivity } from '@gitroom/orchestrator/activities/postonce.activity';
import { postoncePublishWorkflowV1 } from './postonce.publish.workflow.v1';

/**
 * One reconciler run, started every 60 s by the Temporal Schedule the backend
 * re-creates at boot (AR-2.2, D-013). Every step reads Postgres, so deleting
 * all workflow state loses nothing (AR-2.1). Steps are independent: one failing
 * does not skip the others (AR-2.12).
 */
const { postonceReconcile } = proxyActivities<PostOnceActivity>({
  startToCloseTimeout: '2 minutes',
  retry: { maximumAttempts: 1 },
});
const { postoncePreflight, postonceTokens, postonceAlerts } = proxyActivities<PostOnceActivity>({
  startToCloseTimeout: '5 minutes',
  retry: { maximumAttempts: 1 },
});

export async function postonceReconcileWorkflowV1() {
  const failed: string[] = [];
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      failed.push(name);
      log.error(`PostOnce reconciler step ${name} failed`, { error: err instanceof Error ? err.message : String(err) });
    }
  };

  await step('reconcile', async () => {
    const r = await postonceReconcile();
    for (const t of r.dispatch) {
      try {
        await startChild(postoncePublishWorkflowV1, {
          // one publish workflow per target at a time; a finished one can run again after a retry
          workflowId: `postonce-publish-${t.targetId}`,
          parentClosePolicy: 'ABANDON',
          workflowIdReusePolicy: 'ALLOW_DUPLICATE',
          args: [{ targetId: t.targetId, organizationId: t.organizationId, taskQueue: t.taskQueue }],
        });
      } catch (err) {
        // already running: the claim in Postgres makes a second start harmless anyway
        if ((err as Error)?.name !== 'WorkflowExecutionAlreadyStartedError') {
          log.error('PostOnce could not start a publish workflow', { targetId: t.targetId, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
  });
  await step('preflight', () => postoncePreflight());
  await step('tokens', () => postonceTokens());
  await step('alerts', () => postonceAlerts());

  if (failed.length) {
    // visible in Temporal; the next run starts in 60 s regardless
    throw ApplicationFailure.nonRetryable(`PostOnce reconciler steps failed: ${failed.join(', ')}`);
  }
}
