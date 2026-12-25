import { randomBytes } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// What an activity returns is written to the job history, which lasts until a
// day after the job ends: a scheduled post kept its channel's login there,
// readable, until it was published (D-169).
const PREFIX = 'enc:v1:';
const channel = {
  id: 'ch1',
  organizationId: 'org1',
  providerIdentifier: 'bluesky',
  token: 'readable-access',
  refreshToken: 'readable-refresh',
};

const load = async (file: string) => import(/* @vite-ignore */ file);
// the real encryption, so what comes out is what the job would really store
let integrationService: any;
const refreshed = {
  accessToken: 'readable-access',
  refreshToken: 'readable-refresh',
  expiresIn: 60,
};
const refreshService = {
  refresh: vi.fn(async (): Promise<object | false> => ({ ...refreshed })),
  setBetweenSteps: vi.fn(),
};
const readable = (value: unknown) => JSON.stringify(value).includes('readable');

describe('D-169 a login handed to a job is never readable in the job history', () => {
  let post: any;
  let integrations: any;

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_PROVIDER', 'local');
    vi.stubEnv('ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    const { EncryptionService } = await load(
      '../../services/encryption.service'
    );
    const { IntegrationService } = await load(
      '../../database/prisma/integrations/integration.service'
    );
    integrationService = Object.assign(
      Object.create(IntegrationService.prototype),
      {
        _encryptionService: new EncryptionService(),
        getIntegrationById: vi.fn(async () => ({ ...channel })),
      }
    );
    const { PostActivity } = await load(
      '@gitroom/orchestrator/activities/post.activity'
    );
    const { IntegrationsActivity } = await load(
      '@gitroom/orchestrator/activities/integrations.activity'
    );
    const stored = {
      id: 'p1',
      content: 'hello',
      publishDate: new Date(),
      state: 'QUEUE',
      integration: channel,
    };
    post = new PostActivity(
      {
        getPostById: async () => ({ ...stored }),
        getPostsRecursively: async () => [
          { ...stored },
          { ...stored, id: 'p2' },
        ],
      },
      {},
      { getSocialIntegration: () => ({}) },
      integrationService,
      refreshService,
      {},
      {},
      {},
      { ownsUpstreamPost: async () => false }
    );
    integrations = new IntegrationsActivity(integrationService, refreshService);
  }, 120000);
  afterAll(() => vi.unstubAllEnvs());

  it('D-169: the post a job waits with, and the posts it sends', async () => {
    const waiting = await post.getPost('org1', 'p1');
    expect(waiting).toMatchObject({ id: 'p1', content: 'hello' });
    expect(waiting.integration.token.startsWith(PREFIX)).toBe(true);
    expect(readable(waiting)).toBe(false);

    const sending = await post.getPostsList('org1', 'p1');
    expect(sending).toHaveLength(2);
    expect(readable(sending)).toBe(false);
  });

  it('D-169: a channel looked up by a job', async () => {
    expect(readable(await post.getIntegrationById('org1', 'ch1'))).toBe(false);
    expect(readable(await integrations.getIntegrationsById('ch1', 'org1'))).toBe(
      false
    );
  });

  it('D-169: a renewed login, whichever job asked for it', async () => {
    for (const renew of [
      () => post.refreshToken(channel),
      () => post.refreshTokenWithCause(channel, 'expired'),
      () => integrations.refreshToken(channel),
    ]) {
      const answer = await renew();
      // the job goes on with it, so it still has to be there
      expect(answer.accessToken.startsWith(PREFIX)).toBe(true);
      expect(answer.expiresIn).toBe(60);
      expect(readable(answer)).toBe(false);
      const next = { ...channel, token: answer.accessToken };
      expect((await integrationService.decryptTokens(next)).token).toBe(
        'readable-access'
      );
    }
  });

  it('D-169: a renewal that failed is still answered as failed', async () => {
    refreshService.refresh.mockResolvedValueOnce(false);
    expect(await post.refreshTokenWithCause(channel, 'expired')).toBe(false);
    refreshService.refresh.mockResolvedValueOnce(false);
    expect(await integrations.refreshToken(channel)).toBe(false);
  });

  it('D-169: a channel that is gone is still answered as gone', async () => {
    integrationService.getIntegrationById.mockResolvedValueOnce(null);
    expect(await post.getIntegrationById('org1', 'gone')).toBeNull();
  });

  it('D-169: the record of a failure keeps no login at all, not even encrypted', async () => {
    const { PostsRepository } = await load(
      '../../database/prisma/posts/posts.repository'
    );
    const create = vi.fn(async (_: { data: { body: string } }) => ({}));
    const update = async () => ({
      id: 'p1',
      organizationId: 'org1',
      integration: { providerIdentifier: 'bluesky' },
    });
    const none = {} as never;
    const repository = new PostsRepository(
      { model: { post: { update } } },
      none,
      none,
      none,
      none,
      { model: { errors: { create } } },
      none
    );
    await repository.changeState('p1', 'ERROR', 'Refused', [
      {
        id: 'p1',
        content: 'hello',
        integration: { ...channel, customInstanceDetails: 'readable-details', picture: 'https://site.test/face.png', profile: 'jane.bsky' },
      },
    ]);
    const { body } = create.mock.calls[0][0].data;
    expect(body).toContain('hello');
    expect(body).toContain('bluesky');
    expect(body).not.toContain('readable');
    // nor what goes when the channel is removed (D-176)
    expect(body).not.toMatch(/face\.png|jane\.bsky/);
  });

  it('D-169: records written before are counted, and emptied only when asked', async () => {
    const { ErrorsRepository } = await load(
      '../../database/prisma/errors/errors.repository'
    );
    const where = { body: { contains: '"token":"' } };
    const count = vi.fn(async () => 2);
    const updateMany = vi.fn(async () => ({ count: 2 }));
    const repository = new ErrorsRepository({
      model: { errors: { count, updateMany } },
    });
    expect(await repository.countWithLogin()).toBe(2);
    expect(count).toHaveBeenCalledWith({ where });
    expect(updateMany).not.toHaveBeenCalled();
    await repository.emptyWithLogin();
    expect(updateMany).toHaveBeenCalledWith({ where, data: { body: '{}' } });
    // the words the old record really held are the ones looked for
    expect(JSON.stringify([{ integration: channel }])).toContain(
      where.body.contains
    );
  });
});
