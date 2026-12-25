import { afterAll, beforeAll, describe } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PublishingRepository } from './publishing.repository';
import { publishingStoreContract } from './store.contract';

/**
 * Runs the store contract against a real Postgres. Set POSTONCE_TEST_DATABASE_URL
 * to a throwaway database that already has the schema (`prisma db push`). It is
 * never DATABASE_URL, so a production database is not touched by accident.
 * Skipped when the variable is not set (Phase 4: no Postgres on the dev machine).
 */
const url = process.env.POSTONCE_TEST_DATABASE_URL;

describe.skipIf(!url)('PublishingStore contract: Postgres through PublishingRepository', () => {
  let prisma: PrismaClient;
  let repo: PublishingRepository;
  let orgId: string;
  let integrationId: string;
  let variantId: string;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const holder = { model: prisma } as never;
    repo = new PublishingRepository(holder, holder, holder, holder, holder);
    const org = await prisma.organization.create({ data: { name: `contract-${randomUUID()}` } });
    orgId = org.id;
    const integ = await prisma.integration.create({
      data: { organizationId: orgId, internalId: randomUUID(), name: 'Contract', providerIdentifier: 'bluesky', type: 'social', token: 'not-a-real-token' },
    });
    integrationId = integ.id;
    const composed = await prisma.composedPost.create({ data: { organizationId: orgId, masterCaption: 'contract', timeZone: 'UTC', localTime: '2027-01-15T09:00' } });
    const variant = await prisma.postVariant.create({ data: { organizationId: orgId, composedPostId: composed.id, integrationId, format: 'post', fields: {}, profileVersion: 1 } });
    variantId = variant.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.postOnceAlert.deleteMany({ where: { organizationId: orgId } });
    await prisma.targetTransition.deleteMany({ where: { organizationId: orgId } });
    await prisma.publishAttempt.deleteMany({ where: { organizationId: orgId } });
    await prisma.publishTarget.deleteMany({ where: { organizationId: orgId } });
    await prisma.postVariant.deleteMany({ where: { organizationId: orgId } });
    await prisma.composedPost.deleteMany({ where: { organizationId: orgId } });
    await prisma.post.deleteMany({ where: { organizationId: orgId } });
    await prisma.integration.deleteMany({ where: { organizationId: orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.$disconnect();
  });

  publishingStoreContract(async () => ({
    store: repo,
    orgId,
    seed: async (p = {}) => {
      const post = await prisma.post.create({
        data: { organizationId: orgId, integrationId, content: 'contract', group: randomUUID(), publishDate: new Date('2027-01-15T09:00:00Z') },
      });
      const t = await prisma.publishTarget.create({
        data: {
          organizationId: p.organizationId ?? orgId,
          variantId,
          postId: post.id,
          integrationId,
          idempotencyKey: randomUUID(),
          state: p.state ?? 'scheduled',
          dueAt: p.dueAt ?? new Date('2027-01-15T08:59:00Z'),
          retryAt: p.retryAt ?? null,
        },
      });
      return t.id;
    },
    transitions: (id) => prisma.targetTransition.findMany({ where: { targetId: id }, orderBy: { createdAt: 'asc' } }),
    attempts: (id) => prisma.publishAttempt.findMany({ where: { targetId: id }, orderBy: { startedAt: 'asc' } }),
    alertCount: (prefix) => prisma.postOnceAlert.count({ where: { dedupeKey: { startsWith: prefix } } }),
  }));
});
