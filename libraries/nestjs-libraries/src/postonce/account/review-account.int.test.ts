import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReviewAccountRepository } from './review-account.repository';
import { newReviewId } from './review-workspace';
import { PublishingRepository } from '../publishing/publishing.repository';
import { WorkspaceLimitsRepository } from './workspace-limits.repository';

const url = process.env.POSTONCE_TEST_DATABASE_URL;

/** The reviewer's account in a real Postgres (D-208). Runs only with a local test database. */
describe.skipIf(!url)('D-208 the reviewer’s account in Postgres', () => {
  let prisma: PrismaClient, review: ReviewAccountRepository, limits: WorkspaceLimitsRepository, publishing: PublishingRepository, organizations: any;
  const id = newReviewId();
  const guest = `org_${randomUUID()}`;
  const email = `${randomUUID()}@example.com`;
  const other = `${randomUUID()}@example.com`;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    review = new ReviewAccountRepository(holder);
    limits = new WorkspaceLimitsRepository(holder, holder, holder, holder, holder);
    publishing = new PublishingRepository(holder, holder, holder, holder, holder);
    // Loaded by name: upstream files are outside the strict PostOnce type check
    const file = '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
    const { OrganizationRepository } = await import(/* @vite-ignore */ file);
    organizations = new OrganizationRepository(holder, holder, holder, holder);
    await prisma.organization.create({
      data: { id: guest, name: 'Guest', users: { create: { role: 'SUPERADMIN', user: { create: { email: other, providerName: 'LOCAL', timezone: 0, activated: true } } } } },
    });
  }, 180000);
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (!prisma) return;
    const mine = { where: { organizationId: { in: [id, guest] } } };
    await prisma.targetTransition.deleteMany(mine);
    await prisma.publishAttempt.deleteMany(mine);
    await prisma.publishTarget.deleteMany(mine);
    await prisma.postVariant.deleteMany(mine);
    await prisma.composedPost.deleteMany(mine);
    await prisma.post.deleteMany(mine);
    await prisma.integration.deleteMany(mine);
    await prisma.rendition.deleteMany(mine);
    await prisma.media.deleteMany({ where: { organizationId: id } });
    await prisma.userOrganization.deleteMany({ where: { organizationId: { in: [id, guest] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [id, guest] } } });
    await prisma.user.deleteMany({ where: { email: { in: [email, other] } } });
    await prisma.$disconnect();
  });

  it('D-208 makes one workspace with one signed-up person, an unknown password and no administrator right over the site', async () => {
    expect(await review.other()).toBeNull();
    expect(await review.create({ id, email, passwordHash: '$2b$10$hash' })).toEqual({ id });
    expect(await review.other()).toBe(id);
    const user = await prisma.user.findFirstOrThrow({ where: { email } });
    expect(user).toMatchObject({ activated: true, isSuperAdmin: false, providerName: 'LOCAL' });
    expect(user.password).toBe('$2b$10$hash');
    const seen = await organizations.getOrgsByUserId(user.id);
    expect(seen.map((org: { id: string }) => org.id)).toEqual([id]);
  });

  it('D-208 the reviewer joins no other workspace and nobody joins theirs', async () => {
    const [reviewer, person] = await Promise.all([email, other].map((address) => prisma.user.findFirstOrThrow({ where: { email: address } })));
    expect(await organizations.addUserToOrg(reviewer.id, 'i1', guest, 'USER')).toBe(false);
    expect(await organizations.addUserToOrg(person.id, 'i2', id, 'USER')).toBe(false);
    expect(await prisma.userOrganization.count({ where: { organizationId: { in: [id, guest] } } })).toBe(2);
  });

  it('D-208 a deleted file still counts', async () => {
    await prisma.media.createMany({ data: [{ organizationId: id, name: 'a.png', path: '/a.png' }, { organizationId: id, name: 'b.png', path: '/b.png', deletedAt: new Date() }] });
    expect(await limits.files(id)).toBe(2);
    expect(await limits.files(guest)).toBe(0);
  });

  it('D-208 the bytes of files and versions are added up, deleted files too', async () => {
    const file = await prisma.media.create({ data: { organizationId: id, name: 'c.mp4', path: '/c.mp4', fileSize: 700, deletedAt: new Date() } });
    const version = { organizationId: id, mediaId: file.id, platform: 'threads', profileVersion: 1 };
    await prisma.rendition.createMany({ data: [{ ...version, format: 'video', probe: { info: { bytes: 300 } } }, { ...version, format: 'image' }] });
    expect(await limits.stored(id)).toEqual({ bytes: 1000, versions: 2 });
    expect(await limits.stored(guest)).toEqual({ bytes: 0, versions: 0 });
  });

  it('D-208 posts left behind by a shut account are not found, claimed or sent, and hold back nobody else’s', async () => {
    const now = new Date('2027-01-15T10:00:00Z');
    const seed = async (organizationId: string, dueAt: Date) => {
      const channel = await prisma.integration.create({ data: { organizationId, internalId: randomUUID(), name: 'Page', providerIdentifier: 'threads', type: 'social', token: 'not-a-real-token' } });
      const composed = await prisma.composedPost.create({ data: { organizationId, masterCaption: 'x', timeZone: 'UTC', localTime: '2027-01-15T09:00' } });
      const variant = await prisma.postVariant.create({ data: { organizationId, composedPostId: composed.id, integrationId: channel.id, format: 'text', fields: {}, profileVersion: 1 } });
      const post = await prisma.post.create({ data: { organizationId, integrationId: channel.id, content: 'x', group: randomUUID(), publishDate: dueAt } });
      return (await prisma.publishTarget.create({ data: { organizationId, variantId: variant.id, postId: post.id, integrationId: channel.id, idempotencyKey: randomUUID(), state: 'scheduled', dueAt } })).id;
    };
    // the review account's post is the older one, so it would come first
    const left = await seed(id, new Date('2027-01-15T08:00:00Z'));
    const theirs = await seed(guest, new Date('2027-01-15T09:00:00Z'));
    const lease = new Date('2027-01-15T10:05:00Z');
    const due = async () => (await publishing.listDispatchable(now, 1000)).map((t) => t.id).filter((t) => [left, theirs].includes(t));
    vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', '');
    expect(await due()).toEqual([theirs]);
    expect(await publishing.claim(left, 'c1', now, lease, 'test')).toBeNull();
    const last = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', `${id};threads;${last}`);
    expect(await due()).toEqual([left, theirs]);
    const claimed = await publishing.claim(left, 'c1', now, lease, 'test');
    // the account shuts between the claim and the last step before the platform
    vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', '');
    expect(await publishing.markCallStarted(left, 'c1', claimed!.attemptId, now)).toBe(false);
    vi.stubEnv('POSTONCE_REVIEW_WORKSPACE', `${id};threads;${last}`);
    expect(await publishing.markCallStarted(left, 'c1', claimed!.attemptId, now)).toBe(true);
  });

  it('D-208 an erased account is no obstacle to the next one', async () => {
    expect(await review.other()).toBe(id);
    // what erase-account leaves
    await prisma.organization.update({ where: { id }, data: { deletedAt: new Date() } });
    expect(await review.other()).toBeNull();
  });
});
