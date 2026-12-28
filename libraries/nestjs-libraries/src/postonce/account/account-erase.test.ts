import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const src = join(__dirname, '..', '..');
const read = (file: string) => readFileSync(join(src, file), 'utf8');

// Tables that hold a workspace or person ID and stay when an account is
// deleted, each with the reason. The privacy page says what stays: a new line
// here needs a line there.
const KEPT: Record<string, string> = {
  UserOrganization: 'two IDs and a role, no content; tells which empty workspace belonged to which empty account',
  Subscription: 'billing record; written only when billing is on (Stripe)',
  UsedCodes: 'billing record; a used code must stay used',
  Credits: 'billing record; counts only',
  MessagesGroup: 'upstream marketplace, nothing in the code writes it',
  Orders: 'upstream marketplace, nothing in the code writes it',
  PayoutProblems: 'upstream marketplace, nothing in the code writes it',
};
const model = (name: string) => name[0].toLowerCase() + name.slice(1);

describe('D-168 deleting an account erases it', () => {
  it('D-168: every table with a workspace or person ID is erased, or kept for a written reason', () => {
    const erase = read('postonce/account/account-erase.repository.ts');
    const models = [
      ...read('database/prisma/schema.prisma').matchAll(
        /^model (\w+) \{([\s\S]*?)^\}/gm
      ),
    ].filter(
      ([, name, body]) =>
        !name.startsWith('mastra_') &&
        /^\s*(organizationId|orgId|userId|buyerOrganizationId|buyerId)\s/m.test(
          body
        )
    );
    expect(models.length).toBeGreaterThan(40);
    const forgotten = models
      .map(([, name]) => name)
      .filter(
        (name) => !KEPT[name] && !erase.includes(`tx.${model(name)}.deleteMany(`)
      );
    expect(forgotten).toEqual([]);
    for (const name of Object.keys(KEPT)) {
      expect(erase).not.toContain(`tx.${model(name)}.deleteMany(`);
    }
  });

  it('D-168: chat threads with the assistant go too', () => {
    const erase = read('postonce/account/account-erase.repository.ts');
    const tables = [
      ...read('database/prisma/schema.prisma').matchAll(
        /^model (mastra_\w+) \{([\s\S]*?)^\}/gm
      ),
    ].filter(([, , body]) => /^\s*resourceId\s/m.test(body));
    // The database client cannot reach these two; the assistant writes them
    // only with tracing or notifications set up, and neither is
    const ignored = tables.filter(([, , body]) => body.includes('@@ignore'));
    expect(ignored.map(([, name]) => name).sort()).toEqual([
      'mastra_ai_spans',
      'mastra_notifications',
    ]);
    expect(tables.length).toBeGreaterThan(5);
    for (const [, name] of tables.filter((table) => !ignored.includes(table))) {
      expect(erase).toContain(`tx.${name}.deleteMany(`);
    }
  });

  it('D-168: the account keeps no name, email or sign-in ID, scrambled or not', () => {
    const body =
      read('database/prisma/users/users.repository.ts').match(
        /\n  async deleteAccount\([\s\S]*?\n  \}\n/
      )?.[0] || '';
    expect(body).toContain('name: null');
    expect(body).toContain('lastName: null');
    expect(body).toContain('providerId: null');
    expect(body).not.toMatch(/hash|md5/);
  });

  describe('the order it works in', () => {
    let AccountEraseService: any;
    beforeAll(async () => {
      // Loaded by name: upstream files are outside the strict PostOnce type check
      const file = './account-erase.service';
      ({ AccountEraseService } = await import(/* @vite-ignore */ file));
    }, 120000);

    const build = (over: Record<string, unknown> = {}) => {
      const order: string[] = [];
      const repository = {
        closeWaitingTargets: async () => void order.push('close waiting posts'),
        getChannels: async () => [{ id: 'ch1', deletedAt: null }, { id: 'ch2', deletedAt: null }, { id: 'ch3', deletedAt: new Date() }],
        getPostsWithJobs: async () => Array.from({ length: 101 }, (_, i) => ({ id: `p${i}` })),
        eraseWorkspace: async () => void order.push('rows'),
      };
      const posts = { stopPostJobs: async (ids: string[]) => void order.push(`stop the jobs of ${ids.length} posts`) };
      const renewals = { stopRefreshWorkflow: async (id: string) => void order.push(`stop renewal ${id}`) };
      const files = { onlyOf: async () => ['https://site.test/uploads/a.png'], ...over };
      const channels = {
        changeActiveCron: async () => true,
        deleteChannel: async (_: string, id: string) =>
          void order.push(`disconnect ${id}`),
      };
      const temporal = {
        client: {
          getRawClient: () => ({
            workflow: {
              list: ({ query }: { query: string }) => {
                order.push(query);
                return [{ workflowId: 'post_1' }];
              },
              getHandle: (id: string) => ({
                terminate: async () => void order.push(`stop ${id}`),
              }),
            },
          }),
        },
      };
      const service = new AccountEraseService(repository, channels, posts, renewals, files, temporal);
      service._storage = {
        isReachable: () => true,
        removeFile: vi.fn(async (url: string) => void order.push(`file ${url}`)),
      };
      return { service, order };
    };

    it('D-168: waiting jobs are stopped, channels disconnected at the platform, files removed, rows last', async () => {
      const { service, order } = build();
      await service.eraseWorkspace('org1');
      expect(order).toEqual([
        // before anything slow: a post that comes due meanwhile must not go out
        'close waiting posts',
        'organizationId="org1" AND ExecutionStatus="Running"',
        'stop post_1',
        // D-176: a repeating post's job does not name the workspace
        'stop the jobs of 100 posts',
        'stop the jobs of 1 posts',
        'disconnect ch1',
        'disconnect ch2',
        // one that was removed before removing ended its renewal job
        'stop renewal ch3',
        'file https://site.test/uploads/a.png',
        'rows',
      ]);
    });

    it('D-168: a file that is already gone is fine; one that is left keeps the rows, which alone know its name', async () => {
      const { service, order } = build();
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      service._storage.removeFile = async () => {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      };
      await service.eraseWorkspace('org1');
      expect(order.at(-1)).toBe('rows');
      expect(error).not.toHaveBeenCalled();

      order.length = 0;
      service._storage.removeFile = async () => {
        throw new Error('disk');
      };
      await expect(service.eraseWorkspace('org1')).rejects.toThrow('1 files');
      expect(order).not.toContain('rows');
      expect(error).toHaveBeenCalledTimes(1);
      error.mockRestore();
    });

    it('D-176: on a machine that cannot see the files nothing is changed: their names are only in the rows', async () => {
      const { service, order } = build();
      service._storage.isReachable = () => false;
      await expect(service.eraseWorkspace('org1')).rejects.toThrow('Run this on the web machine');
      expect(order).toEqual([]);
      // a workspace that has no files is erased anywhere
      const empty = build({ onlyOf: async () => [] });
      empty.service._storage.isReachable = () => false;
      await empty.service.eraseWorkspace('org1');
      expect(empty.order.at(-1)).toBe('rows');
    });
  });
});

describe('D-176 the people around a deleted account', () => {
  const root = join(__dirname, '..', '..', '..', '..', '..');

  it('D-176: the other members of a workspace lose it after it is erased, not before a deletion that may still fail', async () => {
    const file = '../../database/prisma/users/users.service';
    const { UsersService } = await import(/* @vite-ignore */ file);
    const order: string[] = [];
    let fail = true;
    const service = Object.assign(Object.create(UsersService.prototype), {
      _logger: { log: () => undefined },
      getOrgsToDeleteForAccount: async () => [{ id: 'org1' }],
      _organizationRepository: {
        getOrgsByUserId: async () => [{ id: 'org1' }],
        getTeam: async () => ({ users: [{ user: { id: 'u1' } }, { user: { id: 'u2' } }] }),
        deleteTeamMember: async (_: string, id: string) => void order.push(`member ${id}`),
        deleteOrganization: async () => void order.push('workspace'),
      },
      _integrationRepository: { deleteIntegrationsForAccount: async () => undefined },
      _accountErase: {
        eraseWorkspace: async () => {
          if (fail) throw new Error('1 files left');
          order.push('erase');
        },
        eraseUser: async () => undefined,
      },
      _usersRepository: { deleteAccount: async () => void order.push('account') },
    });
    await expect(service.deleteAccount('u1')).rejects.toThrow('1 files left');
    expect(order).toEqual([]);
    fail = false;
    await service.deleteAccount('u1');
    expect(order).toEqual(['erase', 'member u2', 'workspace', 'account']);
  }, 120000);

  it('D-176: a deletion that stops halfway says so, and that pressing it again goes on', () => {
    const controller = readFileSync(join(root, 'apps/backend/src/api/routes/users.controller.ts'), 'utf8');
    expect(controller).toMatch(/try \{\s*await this\._userService\.deleteAccount\(user\.id\);\s*\} catch[\s\S]{0,400}Press Delete Account again to finish/);
  });

  it('D-176: the command says before it erases anything how many other people lose a workspace', () => {
    expect(readFileSync(join(root, 'apps/commands/src/tasks/erase.account.ts'), 'utf8')).toMatch(/Other people who lose access: \$\{/);
  });
});

describe('D-168 the commands that clean up can be run where the app runs', () => {
  const root = join(__dirname, '..', '..', '..', '..', '..');

  it('D-168: the image build builds them, and the app they are in is given what its services ask for', () => {
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.build).toContain('--filter ./apps/commands');
    const module = readFileSync(join(root, 'apps/commands/src/command.module.ts'), 'utf8');
    expect(module).toContain('getTemporalModule(false)');
    for (const task of ['WipeDisconnected', 'EraseAccount', 'CleanFailures', 'SuspendWorkspace']) expect(module).toContain(`    ${task},`);
    // open connections kept a finished command running for ever
    expect(readFileSync(join(root, 'apps/commands/src/main.ts'), 'utf8')).toContain('process.exit(0)');
  });
});
