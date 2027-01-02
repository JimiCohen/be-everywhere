import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { RenditionTargetDto } from '@gitroom/nestjs-libraries/dtos/postonce/media.dto';
import { NO_REMAKE, STORAGE_FULL } from '../account/workspace-limits';
import { RenditionJobsService } from './rendition.jobs';
import { MediaUnavailableError } from './rendition.service';
import { assertSmallPayload, MAX_MEDIA_PAYLOAD_BYTES, MEDIA_TASK_QUEUE } from './workflow-args';

const root = resolve(__dirname, '../../../../..');
const workflowFile = join(root, 'apps/orchestrator/src/workflows/postonce/postonce.media.workflow.v1.ts');
const activityFile = join(root, 'apps/orchestrator/src/activities/postonce-media.activity.ts');

function jobs(owned = true, room: { versions: number; bytes: number } | null = null) {
  const start = vi.fn(async () => ({}));
  const temporal = { client: { getRawClient: () => ({ workflow: { start } }) } };
  const repo = { mediaForBuild: vi.fn(async () => (owned ? { id: 'm', name: 'a.jpg', path: 'p' } : null)), listForMedia: vi.fn() };
  return { service: new RenditionJobsService(temporal as never, repo as never, { roomForVersions: async () => room } as never), start };
}

describe('AR-4.7 media travels through jobs as IDs, never bytes', () => {
  it('AR-4.7 a rendition job carries the media ID and settings only', async () => {
    const { service, start } = jobs();
    await service.renditions('org', 'media-1', [{ platform: 'instagram', format: 'image' }]);
    const [name, opts] = start.mock.calls[0] as unknown as [string, { args: unknown[]; taskQueue: string; workflowId: string }];
    expect(name).toBe('postonceRenditionsWorkflowV1');
    expect(opts.args).toEqual([{ organizationId: 'org', mediaId: 'media-1', targets: [{ platform: 'instagram', format: 'image' }] }]);
    expect(JSON.stringify(opts.args).length).toBeLessThan(500);
  });

  it('AR-4.7 a payload big enough to hold a file is refused before it reaches the workflow engine', async () => {
    const { service, start } = jobs();
    const cue = { startSec: 0, endSec: 1, text: 'x'.repeat(MAX_MEDIA_PAYLOAD_BYTES) };
    await expect(service.renditions('org', 'media-1', [{ platform: 'tiktok', format: 'video', captions: [cue] }])).rejects.toMatchObject({ status: 413, message: expect.stringMatching(/media IDs, not files/) });
    expect(start).not.toHaveBeenCalled();
    expect(() => assertSmallPayload({ mediaId: 'm' })).not.toThrow();
  });

  it('D-208 a workspace with a quota starts no version beyond it and makes none again', async () => {
    const one = { platform: 'instagram', format: 'image' };
    const ask = async (room: { versions: number; bytes: number }, targets: { platform: string; format: string; replace?: boolean }[]) => {
      const { service, start } = jobs(true, room);
      const answer = await service.renditions('org', 'media-1', targets).then(() => 'started', (e: Error) => e.message);
      expect(start).toHaveBeenCalledTimes(answer === 'started' ? 1 : 0);
      return answer;
    };
    expect(await ask({ versions: 1, bytes: 1 }, [one])).toBe('started');
    expect(await ask({ versions: 1, bytes: 1 }, [one, one])).toBe(STORAGE_FULL);
    expect(await ask({ versions: 1, bytes: 0 }, [one])).toBe(STORAGE_FULL);
    expect(await ask({ versions: 9, bytes: 9 }, [{ ...one, replace: true }])).toBe(NO_REMAKE);
  });

  it('AR-0.1 no job starts for media of another organization', async () => {
    const { service, start } = jobs(false);
    await expect(service.renditions('org-b', 'media-1', [{ platform: 'x', format: 'image' }])).rejects.toMatchObject({ status: 404 });
    await expect(service.document('org-b', ['media-1'], 'linkedin', 'document')).rejects.toThrow(/not found/);
    expect(start).not.toHaveBeenCalled();
  });

  it('the same request joins the running workflow instead of building twice', async () => {
    const { service, start } = jobs();
    await service.renditions('org', 'media-1', [{ platform: 'x', format: 'image' }]);
    await service.renditions('org', 'media-1', [{ platform: 'x', format: 'image' }]);
    await service.renditions('org-2', 'media-1', [{ platform: 'x', format: 'image' }]);
    const [a, b, c] = start.mock.calls.map((x) => (x as unknown as [string, { workflowId: string; workflowIdConflictPolicy: string; typedSearchAttributes: unknown }])[1]);
    expect(a.workflowId).toBe(b.workflowId);
    expect(a.workflowId).not.toBe(c.workflowId);
    expect(a.workflowIdConflictPolicy).toBe('USE_EXISTING');
    expect(JSON.stringify(a.typedSearchAttributes)).toMatch(/organizationId/);
  });

  it('AR-4.7 the workflow and activity files read no files and pass no buffers; builds run on their own queue', () => {
    for (const f of [workflowFile, activityFile]) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/from 'fs'|readFile|Buffer|base64|\btoken\b|\bIntegration\b/);
    }
    const wf = readFileSync(workflowFile, 'utf8');
    expect(wf).toMatch(/taskQueue: MEDIA_TASK_QUEUE/);
    expect(wf).toMatch(/heartbeatTimeout: MEDIA_HEARTBEAT_TIMEOUT/);
    // the non-retryable type is the error's own name, so a rename cannot silently re-enable retries
    expect(wf).toContain(`nonRetryableErrorTypes: ['${new MediaUnavailableError('x').name}']`);
    expect(readFileSync(activityFile, 'utf8')).toMatch(/withHeartbeat/);
    expect(MEDIA_TASK_QUEUE).toBe('postonce-media');
  });
});

describe('request checks', () => {
  it('owner overrides take rule IDs mapped to true or false only', async () => {
    const check = async (overrides: unknown) => (await validate(plainToInstance(RenditionTargetDto, { platform: 'x', format: 'image', overrides }))).length;
    expect(await check({ 'ALL-11': false, 'IG-7': true })).toBe(0);
    expect(await check({ 'ALL-11': 'no' })).toBeGreaterThan(0);
    expect(await check({ '__proto__x': true })).toBeGreaterThan(0);
    expect(await check([true])).toBeGreaterThan(0);
  });
});

describe('D-210 no job for a file the worker cannot read', () => {
  it('D-210 with the files on another machine nothing is started, and the reason is said', async () => {
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('FLY_PROCESS_GROUP', 'web');
    const { service, start } = jobs();
    await expect(service.renditions('org', 'm', [{ platform: 'x', format: 'image' }])).rejects.toMatchObject({ status: 409, message: 'Pictures and video cannot be sent from Schedule yet.' });
    await expect(service.document('org', ['m'], 'linkedin', 'document')).rejects.toMatchObject({ status: 409 });
    expect(start).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
