import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { StoredFilesRepository } from '../storage/stored-files.repository';
import { StoredFilesService } from '../storage/stored-files.service';
import { AccountEraseRepository } from './account-erase.repository';

/**
 * Erases a filled workspace in a real Postgres, next to one that must stay.
 * Set POSTONCE_TEST_DATABASE_URL to a throwaway database that already has the
 * schema (never DATABASE_URL). Skipped when the variable is not set.
 */
const url = process.env.POSTONCE_TEST_DATABASE_URL;

describe.skipIf(!url)('D-168 erasing a workspace in Postgres', () => {
  let prisma: PrismaClient;
  let repository: AccountEraseRepository;
  let files: StoredFilesRepository;

  const fill = async (shared: string) => {
    const user = await prisma.user.create({
      data: { email: `${randomUUID()}@example.test`, providerName: 'LOCAL', timezone: 0, password: 'x' },
    });
    const org = await prisma.organization.create({
      data: { name: 'Erase me', apiKey: 'key', users: { create: { userId: user.id, role: 'SUPERADMIN' } } },
    });
    const organizationId = org.id;
    const customer = await prisma.customer.create({ data: { name: 'Client', orgId: organizationId } });
    const channel = await prisma.integration.create({
      data: {
        organizationId, internalId: randomUUID(), name: 'Channel', providerIdentifier: 'bluesky', type: 'social',
        token: 'not-a-real-token', customerId: customer.id, picture: `https://site.test/uploads/${organizationId}-face.png`,
      },
    });
    const file = await prisma.media.create({
      data: { organizationId, name: 'a.png', path: `https://site.test/uploads/${organizationId}.png`, thumbnail: shared },
    });
    await prisma.user.update({ where: { id: user.id }, data: { pictureId: file.id } });
    await prisma.rendition.create({
      data: { organizationId, mediaId: file.id, platform: 'bluesky', format: 'post', profileVersion: 1, publicUrl: `https://site.test/uploads/${organizationId}-r.jpg` },
    });
    const parent = await prisma.post.create({
      data: { organizationId, integrationId: channel.id, content: 'private words', group: randomUUID(), publishDate: new Date(),
        // converted for one platform: the copy is named in no other row
        image: JSON.stringify([{ id: file.id, path: `https://site.test/uploads/${organizationId}-copy.jpeg` }, { path: shared }]) },
    });
    const post = await prisma.post.create({
      data: { organizationId, integrationId: channel.id, content: 'a reply', group: randomUUID(), publishDate: new Date(), parentPostId: parent.id },
    });
    const tag = await prisma.tags.create({ data: { name: 't', color: '#fff', orgId: organizationId } });
    await prisma.tagsPosts.create({ data: { postId: post.id, tagId: tag.id } });
    const comment = await prisma.comments.create({ data: { organizationId, postId: post.id, userId: user.id, content: 'c' } });
    await prisma.comments.create({ data: { organizationId, postId: post.id, userId: user.id, content: 'd', parentId: comment.id } });
    await prisma.errors.create({ data: { organizationId, postId: post.id, message: 'm', platform: 'bluesky' } });
    const composed = await prisma.composedPost.create({ data: { organizationId, masterCaption: 'private words', timeZone: 'UTC', localTime: '2027-01-15T09:00' } });
    const variant = await prisma.postVariant.create({
      data: { organizationId, composedPostId: composed.id, integrationId: channel.id, format: 'post', fields: {}, profileVersion: 1 },
    });
    const target = await prisma.publishTarget.create({
      data: { organizationId, variantId: variant.id, postId: post.id, integrationId: channel.id, idempotencyKey: randomUUID(), dueAt: new Date(), state: 'scheduled' },
    });
    await prisma.targetTransition.create({ data: { organizationId, targetId: target.id, toState: 'scheduled', actor: 'test' } });
    await prisma.mastra_threads.create({ data: { id: randomUUID(), resourceId: organizationId, title: 't', createdAt: new Date(), updatedAt: new Date() } as never });
    return { organizationId, userId: user.id };
  };
  const counts = async (organizationId: string) => ({
    posts: await prisma.post.count({ where: { organizationId } }),
    composed: await prisma.composedPost.count({ where: { organizationId } }),
    targets: await prisma.publishTarget.count({ where: { organizationId } }),
    media: await prisma.media.count({ where: { organizationId } }),
    renditions: await prisma.rendition.count({ where: { organizationId } }),
    channels: await prisma.integration.count({ where: { organizationId } }),
    comments: await prisma.comments.count({ where: { organizationId } }),
    customers: await prisma.customer.count({ where: { orgId: organizationId } }),
    threads: await prisma.mastra_threads.count({ where: { resourceId: organizationId } }),
  });

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    files = new StoredFilesRepository(holder, holder, holder, holder, holder);
    repository = new AccountEraseRepository(holder, holder, holder, holder, holder, holder);
  });
  afterAll(() => prisma?.$disconnect());

  it('D-168: one workspace is emptied and the other is untouched', async () => {
    const shared = `https://site.test/uploads/${randomUUID()}.png`;
    const gone = await fill(shared);
    const stays = await fill(shared);
    const before = await counts(stays.organizationId);

    const storage = Object.assign(new StoredFilesService(files) as Pick<StoredFilesService, 'onlyOf'>, { _storage: { isStoredUrl: (url: string) => url.startsWith('https://site.test/uploads/') } });
    const own = await storage.onlyOf(gone.organizationId);
    // a file another workspace also shows is not ours to remove
    expect(own).not.toContain(shared);
    expect(own.sort()).toEqual([
      `https://site.test/uploads/${gone.organizationId}-copy.jpeg`,
      `https://site.test/uploads/${gone.organizationId}-face.png`,
      `https://site.test/uploads/${gone.organizationId}-r.jpg`,
      `https://site.test/uploads/${gone.organizationId}.png`,
    ].sort());

    // D-176: a file is in use wherever a row names it: a converted copy only in its post, a rendition only in its row
    const names = ['-copy.jpeg', '-face.png', '-r.jpg', '.png'].map((end) => `https://site.test/uploads/${stays.organizationId}${end}`);
    expect((await files.named({}, [...names, 'https://site.test/uploads/nobody.png'])).sort()).toEqual(expect.arrayContaining(names));
    expect(await files.named({}, ['https://site.test/uploads/nobody.png'])).toEqual([]);

    // D-176: jobs that do not name the workspace are found by the post and the channel
    expect((await repository.getPostsWithJobs(gone.organizationId)).length).toBe(1);
    expect((await repository.getChannels(gone.organizationId)).map(({ deletedAt }) => deletedAt)).toEqual([null]);

    // nothing goes out while the rest is being removed
    await repository.closeWaitingTargets(gone.organizationId);
    expect((await prisma.publishTarget.findFirst({ where: { organizationId: gone.organizationId } }))?.state).toBe('skipped');
    expect((await prisma.publishTarget.findFirst({ where: { organizationId: stays.organizationId } }))?.state).toBe('scheduled');

    await repository.eraseWorkspace(gone.organizationId);
    expect(Object.values(await counts(gone.organizationId)).every((n) => n === 0)).toBe(true);
    expect(await counts(stays.organizationId)).toEqual(before);
    expect(await prisma.organization.findUnique({ where: { id: gone.organizationId } })).toMatchObject({ apiKey: null, description: null });
    expect((await prisma.organization.findUnique({ where: { id: gone.organizationId } }))?.name).not.toContain('Erase me');

    // a second run finds nothing to do and does not fail
    await repository.eraseWorkspace(gone.organizationId);
    await repository.eraseUser(gone.userId);
    await repository.eraseWorkspace(stays.organizationId);
  });

  it('D-168: an address finds its own account only, and only the workspaces that go with it', async () => {
    const mark = randomUUID().slice(0, 8);
    const person = (email: string, over = {}) =>
      prisma.user.create({ data: { email, providerName: 'LOCAL', timezone: 0, password: 'x', ...over } });
    const workspace = (owners: string[], deletedAt: Date | null = null) =>
      prisma.organization.create({ data: { name: 'w', deletedAt, users: { create: owners.map((userId) => ({ userId, role: 'SUPERADMIN' as const })) } } });

    // "_" matches any character in an ILIKE
    const own = await person(`jane_doe.${mark}@example.test`);
    const other = await person(`janeXdoe.${mark}@example.test`);
    const mine = await workspace([own.id]);
    await workspace([own.id, other.id]);
    // a colleague loses the workspace with it (D-176)
    await prisma.userOrganization.create({ data: { organizationId: mine.id, userId: other.id, role: 'USER' } });
    // deleted by the version before this one: the address was scrambled, not emptied
    const scrambled = createHash('md5').update(`jane_doe.${mark}@example.test`).digest('hex');
    const before = await person(`deleted_${scrambled}_abc`, { deletedAt: new Date() });
    const old = await workspace([before.id], new Date());

    const found = await repository.getAccounts(` Jane_Doe.${mark}@example.test `);
    expect(found.map(({ id }) => id).sort()).toEqual([own.id, before.id].sort());
    expect(found.find(({ id }) => id === own.id)).toMatchObject({ deleted: false, workspaces: [mine.id], otherMembers: 1 });
    expect(found.find(({ id }) => id === before.id)).toMatchObject({ deleted: true, workspaces: [old.id], otherMembers: 0 });
  });
});
