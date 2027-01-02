import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { HELD_HINT, HELD_NOTE, HELD_REASON, onlySuspendedLeft, ownsSuspendedWorkspace, SUSPENDED, suspendWorkspace, usableWorkspaces } from './suspension';
import { SuspensionRepository } from './suspension.repository';
import { SuspensionService } from './suspension.service';
import { PublishingRepository } from '../publishing/publishing.repository';
import { WorkspaceLimitsService } from './workspace-limits.service';

const root = join(__dirname, '../../../../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const at = new Date('2026-12-28T10:00:00Z');
const membership = (role: string, suspendedAt: Date | null = null, disabled = false) => ({ suspendedAt, users: [{ role, disabled }] });

describe('D-194 who is stopped at sign-in', () => {
  it('D-194 the owner of a suspended workspace is stopped everywhere, also in a workspace they only belong to', () => {
    expect(ownsSuspendedWorkspace([membership('SUPERADMIN', at), membership('USER')])).toBe(true);
    expect(ownsSuspendedWorkspace([membership('SUPERADMIN'), membership('USER')])).toBe(false);
  });

  it('D-194 a member who does not own it loses only the suspended workspace', () => {
    const theirs = [membership('USER', at), membership('SUPERADMIN')];
    expect(ownsSuspendedWorkspace(theirs)).toBe(false);
    expect(usableWorkspaces(theirs)).toEqual([theirs[1]]);
    expect(onlySuspendedLeft(theirs)).toBe(false);
  });

  it('D-194 a member whose only workspace is suspended is told so, not signed out without a word', () => {
    expect(onlySuspendedLeft([membership('ADMIN', at)])).toBe(true);
    // somebody removed from a team is not told about a suspension
    expect(onlySuspendedLeft([membership('USER', at, true)])).toBe(false);
    expect(onlySuspendedLeft([])).toBe(false);
  });

  it('D-194 the session check answers with the sentence on every request, so an open session stops at once', () => {
    const middleware = read('apps/backend/src/services/auth/auth.middleware.ts');
    const check = middleware.indexOf('ownsSuspendedWorkspace(memberOf) || onlySuspendedLeft(memberOf)');
    expect(check).toBeGreaterThan(0);
    expect(middleware.slice(check, check + 200)).toContain('res.status(403).json({ message: SUSPENDED })');
    expect(check).toBeLessThan(middleware.indexOf('req.org = setOrg'));
    expect(SUSPENDED).not.toMatch(/[—–]/);
  });
});

describe('D-194 keys, tokens and other ways in', () => {
  it('D-194 an API key and an app token of a suspended workspace find no workspace', () => {
    const orgs = read('libraries/nestjs-libraries/src/database/prisma/organizations/organization.repository.ts');
    const byKey = orgs.slice(orgs.indexOf('getOrgByApiKey('), orgs.indexOf('getOrgByApiKey(') + 320);
    expect(byKey).toContain('suspendedAt: null');
    const oauth = read('libraries/nestjs-libraries/src/database/prisma/oauth/oauth.repository.ts');
    const byToken = oauth.slice(oauth.indexOf('findByAccessToken('), oauth.indexOf('findByAccessToken(') + 420);
    expect(byToken).toContain('suspendedAt: null');
  });

  it('D-194 nobody joins a suspended workspace, its owner joins no other, and their address makes no second account', () => {
    const orgs = read('libraries/nestjs-libraries/src/database/prisma/organizations/organization.repository.ts');
    const join_ = orgs.slice(orgs.indexOf('async addUserToOrg('));
    expect(join_.indexOf("OR: [{ organizationId: orgId }, { userId, role: 'SUPERADMIN' }]")).toBeGreaterThan(0);
    expect(join_.indexOf('if (suspended) {')).toBeLessThan(join_.indexOf('userOrganization.create('));
    const auth = read('apps/backend/src/services/auth/auth.service.ts');
    const can = auth.slice(auth.indexOf('async canRegister('), auth.indexOf('async canRegister(') + 800);
    expect(can).toContain('ownsSuspendedWorkspace(');
    expect(can.indexOf('ownsSuspendedWorkspace(')).toBeLessThan(can.indexOf('DISABLE_REGISTRATION'));
  });

  it('D-194 a suspended workspace stores no channel and no new token, the owner’s own workspace included', async () => {
    vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', 'org_owner');
    const repository = { suspended: vi.fn(async () => true), hasChannel: vi.fn(async () => true), channels: vi.fn(async () => 0), postsScheduledSince: vi.fn(async () => 0) };
    const limits = new WorkspaceLimitsService(repository as never);
    await expect(limits.mayConnect('org_owner', 'mastodon', 'm-1', 'Mastodon')).rejects.toThrow(SUSPENDED);
    await expect(limits.mayConnect('org_guest', 'mastodon', 'm-1', 'Mastodon')).rejects.toThrow(SUSPENDED);
    vi.unstubAllEnvs();
  });
});

describe('D-194 a suspended account’s scheduled post does not go out', () => {
  const recording = () => {
    const seen: Record<string, unknown>[] = [];
    const publishTarget = {
      findMany: vi.fn(async (args: { where: Record<string, unknown> }) => (seen.push(args.where), [])),
      findUnique: vi.fn(async () => ({ state: 'scheduled', organizationId: 'org_1' })),
      updateMany: vi.fn(async (args: { where: Record<string, unknown> }) => (seen.push(args.where), { count: 0 })),
    };
    const model = { publishTarget, $transaction: (run: (tx: unknown) => unknown) => run({ publishTarget }) };
    const holder = { model } as never;
    return { seen, repo: new PublishingRepository(holder, holder, holder, holder, holder) };
  };
  const notSuspended = { organization: { suspendedAt: null } };

  it('D-194 it is not found when its time comes', async () => {
    const { repo, seen } = recording();
    await repo.listDispatchable(at, 10);
    expect(seen[0]).toMatchObject(notSuspended);
  });

  it('D-194 it cannot be claimed, also by a job that already knows its ID', async () => {
    const { repo, seen } = recording();
    expect(await repo.claim('t1', 'claim', at, new Date(at.getTime() + 60000), 'worker')).toBeNull();
    expect(seen[0]).toMatchObject({ id: 't1', ...notSuspended });
  });

  it('D-194 a post claimed a moment before the suspension stops at the last step before the platform', async () => {
    const { repo, seen } = recording();
    expect(await repo.markCallStarted('t1', 'claim', 'attempt', at)).toBe(false);
    expect(seen[0]).toMatchObject({ id: 't1', state: 'publishing', ...notSuspended });
    // the engine sends nothing when that step says no
    const engine = read('libraries/nestjs-libraries/src/postonce/publishing/engine.ts');
    const gate = engine.indexOf('lost = !(await this.store.markCallStarted(');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(engine.indexOf('result = await adapter.publish(req, sending)'));
    expect(engine).toContain("if (!adapter.preparesFirst && !(await sending())) return { status: 'claim_lost' };");
    // one that prepares first asks it itself, right before the call that publishes (tested in instagram.test.ts)
    expect(engine).toContain("if (lost) return { status: 'claim_lost' };");
  });

  it('D-194 if the check cannot be read, nothing is sent', async () => {
    const failing = { model: { $transaction: async () => Promise.reject(new Error('database away')) } } as never;
    const repo = new PublishingRepository(failing, failing, failing, failing, failing);
    await expect(repo.markCallStarted('t1', 'claim', 'attempt', at)).rejects.toThrow('database away');
    const organization = { findUnique: vi.fn(async () => Promise.reject(new Error('database away'))) };
    const suspension = new SuspensionRepository({ model: { organization } } as never, {} as never, {} as never, {} as never);
    await expect(suspension.isSuspended('org_1')).rejects.toThrow('database away');
    // a workspace that is not there is treated as suspended
    organization.findUnique.mockResolvedValueOnce(null as never);
    expect(await suspension.isSuspended('gone')).toBe(true);
  });

  it('D-194 upstream’s own posting step asks right before the platform, and so do the other worker paths', () => {
    const activity = read('apps/orchestrator/src/activities/post.activity.ts');
    const body = activity.slice(activity.indexOf('private async postSocialBody('));
    expect(body.indexOf('this._suspension.isSuspended(integration.organizationId)')).toBeGreaterThan(0);
    expect(body.indexOf('this._suspension.isSuspended(')).toBeLessThan(body.indexOf('getSocialIntegration('));
    for (const [file, method] of [
      ['libraries/nestjs-libraries/src/postonce/connections/connections.repository.ts', 'async listConnections('],
      ['libraries/nestjs-libraries/src/database/prisma/integrations/integration.repository.ts', 'async needsToBeRefreshed('],
      ['libraries/nestjs-libraries/src/database/prisma/automations/automation.repository.ts', 'getIntegrationsByInternalId('],
      ['libraries/nestjs-libraries/src/database/prisma/automations/automation.repository.ts', 'getActiveAutomationPlatforms('],
      ['libraries/nestjs-libraries/src/postonce/alerts/alerts.repository.ts', 'async listPending('],
      ['libraries/nestjs-libraries/src/postonce/publishing/publishing.repository.ts', 'async listPreflightDue('],
    ]) {
      const source = read(file);
      expect(source.slice(source.indexOf(method), source.indexOf(method) + 700), `${file} ${method}`).toMatch(/organization: workspaceRuns\(process\.env(, now)?\)/);
    }
  });
});

describe('D-214 automatic replies that were queued before', () => {
  const run = async (isSuspended: () => Promise<boolean>) => {
    vi.stubEnv('AUTOMATIONS_VERIFY_TOKEN', 'made-up');
    vi.stubEnv('AUTOMATIONS_WEBHOOKS_ONLY', '');
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const [folder, helper] = ['../../database/prisma/automations/automation.service', '@gitroom/helpers/utils/automations.enabled'];
    const { AutomationService } = await import(/* @vite-ignore */ folder);
    expect((await import(/* @vite-ignore */ helper)).automationsEnabled()).toBe(true);
    const updateRun = vi.fn(async (..._: unknown[]) => undefined);
    const getIntegrationById = vi.fn(async () => null);
    const service = Object.assign(Object.create(AutomationService.prototype), {
      _automationRepository: { getRun: async () => ({ status: 'QUEUED', organizationId: 'org_1', integrationId: 'i1', automation: { activated: true, deletedAt: null } }), updateRun },
      _integrationService: { getIntegrationById },
      _suspension: { isSuspended: vi.fn(isSuspended) },
    });
    const end = await service.runAutomation('r1').catch((e: Error) => e);
    vi.unstubAllEnvs();
    return { end, updateRun, getIntegrationById, asked: service._suspension.isSuspended };
  };

  it('D-214 are not sent once the workspace is suspended or shut, and its channel is not even read', async () => {
    const shut = await run(async () => true);
    expect(shut.asked).toHaveBeenCalledWith('org_1');
    expect(shut.updateRun).toHaveBeenCalledWith('r1', { status: 'SKIPPED', reason: 'The workspace is suspended' });
    expect(shut.getIntegrationById).not.toHaveBeenCalled();
    // an open one goes on
    expect((await run(async () => false)).getIntegrationById).toHaveBeenCalled();
  }, 120_000);

  it('D-214 wait when that cannot be asked', async () => {
    const away = await run(async () => Promise.reject(new Error('database away')));
    expect(away.end).toBeInstanceOf(Error);
    expect(away.updateRun).not.toHaveBeenCalled();
    expect(away.getIntegrationById).not.toHaveBeenCalled();
  });
});

describe('D-194 waiting posts are held, not cancelled, and never go out by themselves', () => {
  const store = () => {
    const targets = [
      { id: 't1', state: 'scheduled' },
      { id: 't2', state: 'preflight_passed' },
    ];
    const transitions: Record<string, unknown>[] = [];
    const attempts: Record<string, unknown>[] = [];
    const alerts = { updateMany: vi.fn(async () => ({ count: 1 })) };
    const posts = { updateMany: vi.fn(async () => ({ count: 3 })) };
    const tx = {
      publishTarget: {
        findMany: vi.fn(async () => targets.filter((t) => ['scheduled', 'preflight_passed'].includes(t.state))),
        updateMany: vi.fn(async ({ where, data }: { where: { id: string; state: string }; data: { state: string } }) => {
          const t = targets.find((x) => x.id === where.id && x.state === where.state);
          if (t) t.state = data.state;
          return { count: t ? 1 : 0 };
        }),
      },
      targetTransition: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => transitions.push(data)) },
      publishAttempt: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => attempts.push(data)) },
      postOnceAlert: alerts,
      post: posts,
    };
    const organization = { update: vi.fn(async () => ({ id: 'org_1' })) };
    const repository = new SuspensionRepository({ model: { organization } } as never, {} as never, {} as never, { model: { $transaction: (run: (t: unknown) => unknown) => run(tx) } } as never);
    return { targets, transitions, attempts, alerts, posts, organization, service: new SuspensionService(repository) };
  };

  it('D-194 suspending marks the workspace first, then moves every waiting post to "needs attention" with a note', async () => {
    const s = store();
    expect(await s.service.suspend('org_1', 'spam', at)).toEqual({ heldTargets: 2, heldPosts: 3 });
    expect(s.organization.update).toHaveBeenCalledWith({ where: { id: 'org_1' }, data: { suspendedAt: at, suspendedReason: 'spam' }, select: { id: true } });
    expect(s.targets.map((t) => t.state)).toEqual(['needs_attention', 'needs_attention']);
    expect(s.transitions).toHaveLength(2);
    expect(s.transitions[0]).toMatchObject({ targetId: 't1', fromState: 'scheduled', toState: 'needs_attention', note: HELD_NOTE });
    // the Failures screen reads the last attempt: the owner sees why it is there and what to do
    expect(s.attempts[0]).toMatchObject({ targetId: 't1', outcome: 'refused', reason: HELD_REASON, userHint: HELD_HINT });
    // alerts that were waiting are closed, so none is sent when the suspension is lifted
    expect(s.alerts.updateMany).toHaveBeenCalledWith({ where: { organizationId: 'org_1', sentAt: null, skippedReason: null }, data: { skippedReason: 'workspace suspended' } });
    // the calendar's waiting posts become drafts again
    expect(s.posts.updateMany).toHaveBeenCalledWith({ where: { organizationId: 'org_1', state: 'QUEUE', deletedAt: null }, data: { state: 'DRAFT' } });
  });

  it('D-194 after --undo nothing goes out by itself: what slipped back into the queue is held before the mark is lifted', async () => {
    const s = store();
    await s.service.suspend('org_1', 'spam', at);
    // a post that was being sent at the moment of suspension fell back into the queue when its claim ran out
    s.targets.push({ id: 't3', state: 'scheduled' });
    expect(await s.service.restore('org_1')).toEqual({ heldTargets: 1, heldPosts: 3 });
    expect(s.targets.map((t) => t.state)).toEqual(['needs_attention', 'needs_attention', 'needs_attention']);
    expect(s.organization.update).toHaveBeenLastCalledWith({ where: { id: 'org_1' }, data: { suspendedAt: null, suspendedReason: null }, select: { id: true } });
    // held posts are not in a state the queue ever picks up: only the owner's own retry or new time sends them
    const states = read('libraries/nestjs-libraries/src/postonce/publishing/states.ts');
    expect(states).toContain("CLAIMABLE_STATES: readonly TargetState[] = ['scheduled', 'preflight_passed']");
  });
});

describe('D-194 the command postonce:suspend-workspace', () => {
  const found = { name: 'Acme', suspendedAt: null as Date | null, waitingTargets: 2, waitingPosts: 1, members: 3 };
  const run = async (over: Partial<Parameters<typeof suspendWorkspace>[0]> = {}) => {
    const lines: string[] = [];
    const deps = {
      apply: false,
      undo: false,
      isOwners: false,
      reason: 'spam',
      find: vi.fn(async () => found as typeof found | null),
      suspend: vi.fn(async () => ({ heldTargets: 2, heldPosts: 1 })),
      restore: vi.fn(async () => ({ heldTargets: 0, heldPosts: 0 })),
      print: (line: string) => lines.push(line),
      ...over,
    };
    await suspendWorkspace(deps);
    return { lines, deps };
  };

  it('D-194 without --apply it says what it found and changes nothing', async () => {
    const { lines, deps } = await run();
    expect(lines[0]).toBe('Workspace: Acme. Members: 3. Suspended: no.');
    expect(lines[1]).toBe('Waiting to be sent: 2 posts in Schedule, 1 posts in the calendar.');
    expect(lines[2]).toContain('Dry run: nothing was changed.');
    expect(deps.suspend).not.toHaveBeenCalled();
  });

  it('D-194 with --apply it suspends and says how many posts it held', async () => {
    const { lines, deps } = await run({ apply: true });
    expect(deps.suspend).toHaveBeenCalledWith('spam');
    expect(lines[2]).toContain('Suspended. Held: 2 posts in Schedule, 1 posts in the calendar.');
  });

  it('D-194 it wants a reason, and does nothing for a workspace that is not there', async () => {
    expect((await run({ apply: true, reason: ' ' })).deps.suspend).not.toHaveBeenCalled();
    const missing = await run({ apply: true, find: vi.fn(async () => null) });
    expect(missing.lines).toEqual(['No such workspace. Nothing was changed.']);
    expect(missing.deps.suspend).not.toHaveBeenCalled();
  });

  it('D-194 it never suspends the owner’s own workspace', async () => {
    const { lines, deps } = await run({ apply: true, isOwners: true });
    expect(deps.suspend).not.toHaveBeenCalled();
    expect(lines.at(-1)).toContain('Nothing was changed.');
  });

  it('D-194 --undo restores only with --apply, and only a workspace that is suspended', async () => {
    expect((await run({ undo: true, apply: true })).deps.restore).not.toHaveBeenCalled();
    const suspended = vi.fn(async () => ({ ...found, suspendedAt: at }));
    expect((await run({ undo: true, find: suspended })).deps.restore).not.toHaveBeenCalled();
    const done = await run({ undo: true, apply: true, find: suspended });
    expect(done.deps.restore).toHaveBeenCalledTimes(1);
    expect(done.lines[2]).toContain('Nothing goes out by itself');
  });

  it('D-194 the command is registered where the other owner commands are, and stops the workspace’s jobs', () => {
    expect(read('apps/commands/src/command.module.ts')).toContain('    SuspendWorkspace,');
    const task = read('apps/commands/src/tasks/suspend.workspace.ts');
    expect(task).toContain("command: 'postonce:suspend-workspace <id>'");
    expect(task).toContain('this._erase.stopJobs(id)');
  });
});

describe('D-194 the release adds two columns and nothing else', () => {
  it('D-194 both are optional, so the release step takes them and the release before this one still runs', () => {
    const schema = read('libraries/nestjs-libraries/src/database/prisma/schema.prisma');
    const organization = schema.slice(schema.indexOf('model Organization {'), schema.indexOf('}', schema.indexOf('model Organization {')));
    expect(organization).toMatch(/\n\s+suspendedAt\s+DateTime\?\n/);
    expect(organization).toMatch(/\n\s+suspendedReason\s+String\?\n/);
  });
});

describe('D-194 the public pages of a suspended workspace’s post', () => {
  it('D-194 the preview and its comments answer 404, like a post that is not there', async () => {
    const post = { findUnique: vi.fn(async () => ({ organization: { id: 'org_1', suspendedAt: at } })) };
    const repository = new SuspensionRepository({} as never, {} as never, { model: { post } } as never, {} as never);
    expect(await repository.postIsOfSuspended('p1')).toBe(true);
    post.findUnique.mockResolvedValueOnce({ organization: { id: 'org_1', suspendedAt: null } } as never);
    expect(await repository.postIsOfSuspended('p1')).toBe(false);
    post.findUnique.mockResolvedValueOnce(null as never);
    expect(await repository.postIsOfSuspended('gone')).toBe(false);
    const controller = read('apps/backend/src/api/routes/public.controller.ts');
    for (const method of ['async getPreview(', 'async getComments(', 'async createComment(']) {
      const body = controller.slice(controller.indexOf(method), controller.indexOf(method) + 260);
      expect(body, method).toContain('await this.hiddenWhenSuspended(');
    }
    expect(controller).toContain("throw new HttpException('Not found', 404)");
  });
});

describe('D-194 after the second review', () => {
  it('D-194 a token is not renewed for a suspended workspace: asked before the platform is called, so the token is not used up', async () => {
    const file = '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
    const { RefreshIntegrationService } = await import(/* @vite-ignore */ file);
    const provider = { refreshToken: vi.fn() };
    const manager = { getSocialIntegration: vi.fn(() => provider) };
    const save = { createOrUpdateIntegration: vi.fn() };
    const refresher = new RefreshIntegrationService(manager, save, {}, { isSuspended: async () => true });
    expect(await refresher.refresh({ organizationId: 'org_1', providerIdentifier: 'mastodon' })).toBe(false);
    expect(manager.getSocialIntegration).not.toHaveBeenCalled();
    expect(provider.refreshToken).not.toHaveBeenCalled();
    expect(save.createOrUpdateIntegration).not.toHaveBeenCalled();
  }, 180000);

  it('D-194 the suspended person reads the sentence: the app shell shows a refusal instead of an empty account', () => {
    const shell = read('apps/frontend/src/components/new-layout/layout.component.tsx');
    expect(shell).toContain('response.status === 403 && data?.message');
    expect(shell.indexOf('if (user.refused) {')).toBeLessThan(shell.indexOf('<ContextWrapper user={user}>'));
    expect(shell).toContain('href="/auth/logout"');
  });

  it('D-194 the owner of a suspended workspace is found whatever case a provider stored the address in', () => {
    const orgs = read('libraries/nestjs-libraries/src/database/prisma/organizations/organization.repository.ts');
    const body = orgs.slice(orgs.indexOf('async ownsSuspendedWorkspace('), orgs.indexOf('async ownsSuspendedWorkspace(') + 700);
    expect(body).toContain("mode: 'insensitive'");
    expect(body).toContain('user.email.toLowerCase() === email.toLowerCase()');
  });
});

describe('D-194 what a suspended person can still do', () => {
  it('D-194 the sentence names the address of the privacy page, for a question, a copy or the deletion of their data', async () => {
    const { BRAND } = await import('../branding/branding');
    expect(SUSPENDED).toContain(BRAND.contactEmail);
    expect(SUSPENDED).toMatch(/copy or the deletion of your data/);
  });

  it('D-194 signing out does not need the server that refuses them: the page itself clears the sign-in', () => {
    const proxy = read('apps/frontend/src/proxy.ts');
    const at = proxy.indexOf("nextUrl.href.indexOf('/auth/logout') > -1");
    expect(at).toBeGreaterThan(0);
    expect(proxy.slice(at, at + 900)).toMatch(/cookies\.set\('auth', ''/);
    expect(read('apps/frontend/src/components/new-layout/layout.component.tsx')).toContain('href="/auth/logout"');
  });

  it('D-194 the owner of a suspended workspace is locked out everywhere, a mere member of one keeps their other workspaces', () => {
    const own = [{ id: 'a', suspendedAt: at, users: [{ role: 'SUPERADMIN' }] }, { id: 'b', suspendedAt: null, users: [{ role: 'USER' }] }];
    const member = [{ id: 'a', suspendedAt: at, users: [{ role: 'USER' }] }, { id: 'b', suspendedAt: null, users: [{ role: 'USER' }] }];
    expect(ownsSuspendedWorkspace(own as never)).toBe(true);
    expect(ownsSuspendedWorkspace(member as never)).toBe(false);
    expect((usableWorkspaces(member as never) as unknown as { id: string }[]).map((o) => o.id)).toEqual(['b']);
  });
});
