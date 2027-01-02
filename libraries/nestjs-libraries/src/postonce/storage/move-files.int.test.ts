import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoveFilesRepository } from './move-files.repository';

const url = process.env.POSTONCE_TEST_DATABASE_URL;
const OLD = 'https://beeverywhere.org/uploads/2026/12/25/abc123.png';
const NEW = 'https://files.beeverywhere.org/abc123.png';

/** The rows that name a file, in a real Postgres (D-212). Runs only with a local test database. */
describe.skipIf(!url)('D-212 the addresses in Postgres', () => {
  let prisma: PrismaClient, repository: MoveFilesRepository;
  const org = `org_${randomUUID()}`;
  const channel = `ch_${randomUUID()}`;
  const post = (over: Record<string, unknown> = {}) =>
    prisma.post.create({ data: { publishDate: new Date(), organizationId: org, integrationId: channel, content: 'Hello', group: 'g', image: JSON.stringify([{ path: OLD }]), ...over } });

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    repository = new MoveFilesRepository(holder, holder, holder, holder, holder, holder, holder, holder);
    await prisma.organization.create({ data: { id: org, name: 'Move' } });
    await prisma.integration.create({ data: { id: channel, organizationId: org, internalId: channel, name: 'c', providerIdentifier: 'x', type: 'social', token: 'none', picture: OLD } });
  }, 180000);
  afterAll(async () => {
    if (!prisma) return;
    const mine = { where: { organizationId: org } };
    await prisma.publishTarget.deleteMany(mine);
    await prisma.postVariant.deleteMany(mine);
    await prisma.composedPost.deleteMany(mine);
    await prisma.post.deleteMany(mine);
    await prisma.media.deleteMany(mine);
    await prisma.sets.deleteMany(mine);
    await prisma.integration.deleteMany(mine);
    await prisma.organization.delete({ where: { id: org } });
    await prisma.$disconnect();
  });

  it('D-212 it finds every place, moves it once, and AR-5.3 leaves a post with a target that is not finished', async () => {
    const media = await prisma.media.create({ data: { organizationId: org, name: 'a', path: OLD, deletedAt: new Date() } });
    const sets = await prisma.sets.create({ data: { organizationId: org, name: 's', content: `{"image":"${OLD}"}` } });
    const [free, waiting] = [await post(), await post()];
    const composed = await prisma.composedPost.create({ data: { organizationId: org, masterCaption: 'Hello', timeZone: 'UTC', localTime: '2027-01-15T09:00' } });
    const variant = await prisma.postVariant.create({ data: { organizationId: org, composedPostId: composed.id, integrationId: channel, format: 'image', fields: {}, profileVersion: 1 } });
    const target = await prisma.publishTarget.create({ data: { organizationId: org, variantId: variant.id, postId: waiting.id, integrationId: channel, idempotencyKey: randomUUID(), state: 'scheduled' } });

    const ids = [media.id, sets.id, free.id, waiting.id, channel];
    const rows = (await repository.rows()).filter((row) => ids.includes(row.id));
    expect(rows.map((row) => `${row.table}.${row.column}:${row.waits}`).sort()).toEqual(['integration.picture:false', 'media.path:false', 'post.image:false', 'post.image:true', 'sets.content:false']);

    const done = await Promise.all(rows.map((row) => repository.replace(row, row.text.replace(OLD, NEW))));
    // asked for all the same, the write itself refuses the post that is not finished
    expect(rows.filter((_, i) => !done[i]).map((row) => row.id)).toEqual([waiting.id]);
    expect((await prisma.media.findUniqueOrThrow({ where: { id: media.id } })).path).toBe(NEW);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: waiting.id } })).image).toContain(OLD);
    // a second write of the same row finds nothing to change
    expect(await repository.replace(rows.find((row) => row.table === 'media')!, NEW)).toBe(false);

    await prisma.publishTarget.update({ where: { id: target.id }, data: { state: 'skipped' } });
    expect((await repository.rows()).filter((row) => ids.includes(row.id)).map((row) => [row.id, row.waits])).toEqual([[waiting.id, false]]);
  });
});
