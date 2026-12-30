import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  disconnectChannel,
  DISCONNECT_NOTES,
  wipeDisconnected,
} from './disconnect';

const channel = {
  id: 'ch1',
  token: 'secret-access',
  refreshToken: 'secret-refresh',
  customInstanceDetails: 'secret-details',
};

describe('D-158 disconnecting a channel removes access, here and at the platform', () => {
  it('D-158: the platform is asked to revoke, then the stored secrets are wiped', async () => {
    const order: string[] = [];
    const revokeAccess = vi.fn(async () => void order.push('revoke'));
    const wipe = vi.fn(async () => (order.push('wipe'), { id: 'ch1' }));
    const result = await disconnectChannel({
      channel,
      provider: { name: 'Mastodon', revokeAccess },
      wipe,
      log: () => undefined,
    });
    expect(revokeAccess).toHaveBeenCalledWith(channel);
    expect(order).toEqual(['revoke', 'wipe']);
    expect(result).toEqual({ id: 'ch1', platformAccess: 'revoked' });
  });

  it('D-158: a failed revoke still wipes here, is logged without secrets, and tells the user what to do', async () => {
    const wipe = vi.fn(async () => ({ id: 'ch1' }));
    const log = vi.fn();
    const result = await disconnectChannel({
      channel,
      provider: {
        name: 'Mastodon',
        revokeAccess: async () => {
          throw new Error('503 for token secret-access');
        },
      },
      wipe,
      log,
    });
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      id: 'ch1',
      platformAccess: 'not_revoked',
      note: 'Disconnected here. Also remove the app in your Mastodon settings.',
    });
    expect(log).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain('ch1');
    expect(logged).not.toMatch(/secret-/);
  });

  it('D-158: a platform with no revoke call is wiped here and the user is told', async () => {
    const wipe = vi.fn(async () => ({ id: 'ch1' }));
    const result = await disconnectChannel({
      channel,
      provider: { name: 'Telegram' },
      wipe,
      log: () => undefined,
    });
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(result.platformAccess).toBe('not_revoked');
    expect(result.note).toBe(DISCONNECT_NOTES.notRevoked('Telegram'));
  });

  it('D-158: a login that another live channel shares is not revoked, and the user is told why', async () => {
    const revokeAccess = vi.fn();
    const wipe = vi.fn(async () => ({ id: 'ch1' }));
    const result = await disconnectChannel({
      channel,
      sharedLogin: true,
      provider: { name: 'X', revokeAccess },
      wipe,
      log: () => undefined,
    });
    expect(revokeAccess).not.toHaveBeenCalled();
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(result.note).toBe(DISCONNECT_NOTES.sharedLogin('X'));
  });

  it('D-158: a platform says in its own words what the user must remove', async () => {
    const result = await disconnectChannel({
      channel,
      provider: { name: 'Bluesky', removeAccessHint: 'Also delete the app password.' },
      wipe: async () => ({ id: 'ch1' }),
      log: () => undefined,
    });
    expect(result.note).toBe('Disconnected here. Also delete the app password.');
  });

  it('D-158: a channel with nothing stored, or an unknown provider, is still wiped', async () => {
    const wipe = vi.fn(async () => ({ id: 'ch1' }));
    const gone = await disconnectChannel({
      channel: null,
      provider: undefined,
      wipe,
      log: () => undefined,
    });
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(gone.platformAccess).toBe('not_revoked');
  });

  it('D-158: the wipe and the deleted mark are one database write, and return no credentials', () => {
    const source = readFileSync(
      join(__dirname, '..', '..', 'database', 'prisma', 'integrations', 'integration.repository.ts'),
      'utf8'
    );
    const body = source.match(/\n  deleteChannel\(org: string, id: string, forget = false\) \{[\s\S]*?\n  \}\n/)?.[0] || '';
    expect(body.match(/\.update\(/g)).toHaveLength(1);
    expect(body).toContain('...this.wiped');
    const wiped = source.match(/\n  private wiped = \{[\s\S]*?\n  \};\n/)?.[0] || '';
    expect(wiped).toContain("token: ''");
    expect(wiped).toContain('refreshToken: null');
    expect(wiped).toContain('customInstanceDetails: null');
    expect(body).toContain('deletedAt: new Date()');
    expect(body).toMatch(/select: \{\s*id: true,\s*\}/);
  });

  it('D-158: the user-facing note has no em or en dash', () => {
    expect(DISCONNECT_NOTES.notRevoked('X')).not.toMatch(/[—–]/);
  });
});

describe('D-158 channels disconnected before the fix: a dry run first', () => {
  // the repository pulls in the database client: slow on a loaded machine
  beforeAll(async () => {
    await repository({});
  }, 120000);

  const where = {
    deletedAt: { not: null },
    OR: [
      { token: { not: '' } },
      { refreshToken: { not: null } },
      { customInstanceDetails: { not: null } },
    ],
  };
  const repository = async (model: object) => {
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '../../database/prisma/integrations/integration.repository';
    const { IntegrationRepository } = await import(/* @vite-ignore */ file);
    return new IntegrationRepository(
      { model: { integration: model } } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
  };

  it('D-158: a shared login is looked for among live channels of every workspace', async () => {
    const count = vi.fn(async () => 1);
    const repo = await repository({ count });
    expect(await repo.countLiveChannelsSharingLogin(['x', 'y'], ['u1'], 'ch1')).toBe(1);
    expect(count).toHaveBeenCalledWith({
      where: {
        id: { not: 'ch1' },
        providerIdentifier: { in: ['x', 'y'] },
        deletedAt: null,
        // D-204: a picker that was never finished is no channel
        inBetweenSteps: false,
        OR: [{ internalId: { in: ['u1'] } }, { rootInternalId: { in: ['u1'] } }],
      },
    });
  });

  it('D-158: the count reads deleted channels that still hold a credential, and changes nothing', async () => {
    const count = vi.fn(async () => 3);
    const updateMany = vi.fn();
    const repo = await repository({ count, updateMany });
    expect(await repo.countDisconnectedWithCredentials()).toBe(3);
    expect(count).toHaveBeenCalledWith({ where });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('D-158: the wipe empties the three credential columns of those channels only', async () => {
    const updateMany = vi.fn(async () => ({ count: 3 }));
    const repo = await repository({ updateMany });
    expect(await repo.wipeDisconnectedCredentials()).toEqual({ count: 3 });
    expect(updateMany).toHaveBeenCalledWith({
      where,
      data: { token: '', refreshToken: null, customInstanceDetails: null },
    });
  });

  it('D-158: the command changes nothing unless it is told to apply', async () => {
    const count = vi.fn(async () => 3);
    const wipe = vi.fn(async () => ({ count: 3 }));
    const lines: string[] = [];
    const print = (line: string) => void lines.push(line);
    await wipeDisconnected({ apply: false, count, wipe, print });
    expect(wipe).not.toHaveBeenCalled();
    expect(lines.join(' ')).toContain('3');
    expect(lines.join(' ')).toContain('nothing was changed');
    await wipeDisconnected({ apply: true, count, wipe, print });
    expect(wipe).toHaveBeenCalledTimes(1);
  });
});
