import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const root = join(__dirname, '..', '..', '..', '..', '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

describe('D-170 removing one channel leaves the posts of the other channels alone', () => {
  let PostsRepository: any;
  let PostsService: any;
  // Loaded by name: upstream files are outside the strict PostOnce type check
  beforeAll(async () => {
    const folder = '../../database/prisma/posts';
    ({ PostsRepository } = await import(/* @vite-ignore */ `${folder}/posts.repository`));
    ({ PostsService } = await import(/* @vite-ignore */ `${folder}/posts.service`));
  }, 120000);

  it('D-170: only the posts of that channel are deleted, never the whole group', async () => {
    const order: string[] = [];
    const findMany = vi.fn(async () => (order.push('read'), [{ id: 'p1' }]));
    const updateMany = vi.fn(async () => (order.push('delete'), { count: 3 }));
    const repository = new PostsRepository({ model: { post: { findMany, updateMany } } });
    expect(await repository.deletePostsForChannel('org1', 'ch1')).toEqual([{ id: 'p1' }]);
    // the ones with a job are read before they are marked, their jobs have to stop
    expect(order).toEqual(['read', 'delete']);
    const where = { organizationId: 'org1', integrationId: 'ch1', deletedAt: null };
    expect(findMany).toHaveBeenCalledWith({
      // a published post can still have a job: it repeats, or a plug waits to repost it
      where: { ...where, parentPostId: null, state: { in: ['QUEUE', 'PUBLISHED'] } },
      select: { id: true },
    });
    expect(updateMany).toHaveBeenCalledWith({ where, data: { deletedAt: expect.any(Date) } });
  });

  it('D-170: the jobs of its posts are stopped, a hundred posts at a time, and a failed question keeps none of the others', async () => {
    const stopped: string[] = [];
    const service = Object.assign(Object.create(PostsService.prototype), {
      _postRepository: { deletePostsForChannel: async () => Array.from({ length: 101 }, (_, i) => ({ id: `p${i}` })) },
      _temporalService: {
        client: {
          getRawClient: () => ({
            workflow: {
              list: ({ query }: { query: string }) => {
                // the server refuses IN on a text attribute
                expect(query).not.toContain(' IN ');
                if (query.includes('"p1"')) throw new Error('down');
                return [{ workflowId: query }];
              },
            },
          }),
          getWorkflowHandle: async (id: string) => ({
            describe: async () => ({ status: { name: 'RUNNING' } }),
            terminate: async () => void stopped.push(id),
          }),
        },
      },
    });
    await service.deletePostsForChannel('org1', 'ch1');
    expect(stopped).toEqual(['(postId="p100") AND ExecutionStatus="Running"']);
  });

  it('D-170: a request without a channel ID is refused before anything is deleted: it would match every channel', () => {
    const source = read('apps/backend/src/api/routes/integrations.controller.ts');
    const guard = source.indexOf("throw new BadRequestException('No channel provided')");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(source.indexOf('deletePostsForChannel('));
  });

  it('D-170: every way to remove a channel uses it', () => {
    for (const file of [
      'apps/backend/src/api/routes/integrations.controller.ts',
      'apps/backend/src/api/routes/enterprise.controller.ts',
      'apps/backend/src/public-api/routes/v1/public.integrations.controller.ts',
    ]) {
      const source = read(file);
      expect(source, file).toContain('deletePostsForChannel(');
      expect(source, file).not.toContain('getPostsForChannel(');
      // D-171: and closes the ones waiting in Schedule, or they would raise alarms and fail at their time
      expect(source, file).toContain('cancelForChannel(');
    }
  });

  it('D-170: the question before it says what happens to waiting posts', () => {
    const menu = read('apps/frontend/src/components/launches/menu/menu.tsx');
    expect(menu).toContain('Posts waiting for it will not be published. Posts for your other channels stay.');
  });
});
