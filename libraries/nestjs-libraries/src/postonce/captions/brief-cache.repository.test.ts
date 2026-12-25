import { describe, expect, it, vi } from 'vitest';
import { CaptionBriefRepository } from './brief-cache.repository';
import type { ContentBrief } from './brief';

const brief: ContentBrief = { version: 1, summary: 's', facts: [], claims: [], names: [], quotes: [], numbers: [], links: [], mentions: [], hashtags: [] };

describe('Brief cache in Postgres (Phase 2b step 3)', () => {
  it('AR-0.1 a brief is read and written under the organization and the source hash only', async () => {
    const findUnique = vi.fn(async () => ({ brief }));
    const upsert = vi.fn(async () => ({ id: 'b' }));
    const cache = new CaptionBriefRepository({ model: { captionBrief: { findUnique, upsert } } } as never).forOrganization('org_a');
    expect(await cache.get('h1')).toEqual(brief);
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId_hash: { organizationId: 'org_a', hash: 'h1' } } }));
    await cache.set('h1', brief);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId_hash: { organizationId: 'org_a', hash: 'h1' } }, create: { organizationId: 'org_a', hash: 'h1', brief } }));
  });

  it('a miss returns undefined so the brief is built once', async () => {
    const cache = new CaptionBriefRepository({ model: { captionBrief: { findUnique: async () => null, upsert: vi.fn() } } } as never).forOrganization('org_a');
    expect(await cache.get('nope')).toBeUndefined();
  });
});
