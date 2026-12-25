import { describe, expect, it, vi } from 'vitest';
import { HandleMapRepository } from './handle-map.repository';
import { HandleMapService } from './handle-map.service';

function setup(rows: { id: string; label: string; platform: string; handle: string }[]) {
  const findMany = vi.fn(async () => rows);
  const upsert = vi.fn(async (a: { create: Record<string, string> }) => ({ id: 'n', ...a.create }));
  const deleteMany = vi.fn(async () => ({ count: 1 }));
  const repo = new HandleMapRepository({ model: { handleMapEntry: { findMany, upsert, deleteMany } } } as never);
  return { s: new HandleMapService(repo), findMany, upsert, deleteMany };
}

describe('Handle map (ALL-3)', () => {
  it('ALL-3 a platform gets only its own handles, and they become the known accounts there', async () => {
    const { s } = setup([
      { id: '1', label: 'Tim', platform: 'bluesky', handle: 'tim.bsky.social' },
      { id: '2', label: 'Tim', platform: 'x', handle: 'TimOnX' },
    ]);
    const forBluesky = await s.forPlatform('org_a', 'bluesky');
    expect(forBluesky.handles).toEqual([{ label: 'Tim', handle: '@tim.bsky.social' }]);
    expect([...forBluesky.knownHandles!]).toEqual(['tim.bsky.social']);
    const forX = await s.forPlatform('org_a', 'x');
    expect([...forX.knownHandles!]).toEqual(['timonx']);
  });

  it('ALL-3 with no handle map at all, handles are unchecked (the owner is asked to confirm), not treated as known', async () => {
    const { s } = setup([]);
    const r = await s.forPlatform('org_a', 'bluesky');
    expect(r.handles).toEqual([]);
    expect(r.knownHandles).toBeNull();
  });

  it('ALL-3 once a map exists, a platform with no entries knows no accounts, so a handle from another platform is blocked', async () => {
    const { s } = setup([{ id: '2', label: 'Tim', platform: 'x', handle: 'TimOnX' }]);
    const r = await s.forPlatform('org_a', 'mastodon');
    expect(r.knownHandles).toEqual(new Set());
  });

  it('ALL-3 a saved handle is stored without the @ and the label is trimmed; a handle with spaces is refused', async () => {
    const { s, upsert } = setup([]);
    await s.save('org_a', { label: ' Tim ', platform: 'bluesky', handle: '@tim.bsky.social' });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId_label_platform: { organizationId: 'org_a', label: 'Tim', platform: 'bluesky' } },
        create: expect.objectContaining({ organizationId: 'org_a', label: 'Tim', platform: 'bluesky', handle: 'tim.bsky.social' }),
      }),
    );
    await expect(s.save('org_a', { label: 'Tim', platform: 'bluesky', handle: 'tim bsky' })).rejects.toThrow(/space/);
    await expect(s.save('org_a', { label: 'Tim', platform: 'myspace', handle: 'tim' })).rejects.toThrow(/not a platform/);
  });

  it('ALL-3 the map is read once for a whole post, whatever the number of channels', async () => {
    const { s, findMany } = setup([{ id: '1', label: 'Tim', platform: 'x', handle: 'TimOnX' }]);
    const of = await s.forOrganization('org_a');
    expect([...of('x').knownHandles!]).toEqual(['timonx']);
    expect(of('bluesky').knownHandles).toEqual(new Set());
    expect(findMany).toHaveBeenCalledOnce();
  });

  it('AR-0.1 reads and deletes are scoped to the organization', async () => {
    const { s, findMany, deleteMany } = setup([]);
    await s.list('org_b');
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'org_b' } }));
    await s.remove('org_b', 'entry-1');
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: 'entry-1', organizationId: 'org_b' } });
  });
});
