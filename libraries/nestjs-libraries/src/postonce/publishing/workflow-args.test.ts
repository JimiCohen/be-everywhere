import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { DEFAULT_LEASE_MS } from './engine';
import {
  PUBLISH_ACTIVITY_TIMEOUT,
  taskQueueFor,
  type PostOnceDispatchItem,
  type PostOncePublishWorkflowArgs,
  type PostOnceReconcileActivityResult,
  type PostOnceTargetActivityArgs,
} from './workflow-args';

const root = resolve(__dirname, '../../../../..');
const workflowDir = join(root, 'apps/orchestrator/src/workflows/postonce');
const activityFile = join(root, 'apps/orchestrator/src/activities/postonce.activity.ts');

describe('AR-8.7 no token or Integration row in workflow or activity payloads', () => {
  it('AR-8.7 every argument field is a string', () => {
    expectTypeOf<PostOncePublishWorkflowArgs[keyof PostOncePublishWorkflowArgs]>().toEqualTypeOf<string>();
    expectTypeOf<PostOnceTargetActivityArgs[keyof PostOnceTargetActivityArgs]>().toEqualTypeOf<string>();
    expectTypeOf<PostOnceDispatchItem[keyof PostOnceDispatchItem]>().toEqualTypeOf<string>();
    expectTypeOf<PostOnceReconcileActivityResult['dispatch'][number]>().toEqualTypeOf<PostOnceDispatchItem>();
  });

  it('AR-8.7 the PostOnce workflow and activity files never mention tokens or the Integration type', () => {
    const files = [...readdirSync(workflowDir).map((f) => join(workflowDir, f)), activityFile];
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/\btoken\b|refreshToken|accessToken|\bIntegration\b/);
      expect(src, f).not.toMatch(/from '@prisma\/client'/);
    }
  });

  it('AR-8.7 a reconcile result, as stored in workflow history, carries IDs only', () => {
    const r: PostOnceReconcileActivityResult = { dispatch: [{ targetId: 't', organizationId: 'o', taskQueue: 'bluesky' }], recovered: 0, errors: 0 };
    expect(JSON.stringify(r)).not.toMatch(/token/i);
  });

  it('the publish activity always times out before the claim lease ends', () => {
    const minutes = Number(PUBLISH_ACTIVITY_TIMEOUT.split(' ')[0]);
    expect(minutes * 60_000).toBeLessThan(DEFAULT_LEASE_MS);
  });

  it('provider families share one task queue, as upstream does', () => {
    expect(taskQueueFor('linkedin-page')).toBe('linkedin');
    expect(taskQueueFor('bluesky')).toBe('bluesky');
  });
});

describe('no test double reaches production code', () => {
  it('production files never import from publishing/testing', () => {
    const dirs = ['publishing', 'alerts', 'connections'].map((d) => join(__dirname, '..', d));
    for (const d of dirs) {
      for (const f of readdirSync(d)) {
        if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue;
        expect(readFileSync(join(d, f), 'utf8'), f).not.toMatch(/from '\.\/testing\/|from '\.\.\/publishing\/testing\//);
      }
    }
    for (const f of [...readdirSync(workflowDir).map((x) => join(workflowDir, x)), activityFile]) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/testing\//);
    }
  });
});
