import { describe, expect, it } from 'vitest';
import { livePublishAdapters } from './adapters';
import { FakeGateway, FakeHttp, FakePlatform, FakeXReader } from './adapters/testing/fake-platforms';
import { LIVE_PLATFORMS, PROVEN_ON_LIVE, landingPlatforms } from './live-platforms';
import { getProfile } from '../profiles';

const adapters = () => {
  const platform = new FakePlatform();
  const gateway = new FakeGateway(platform, (post) => ({ postId: post.id, releaseURL: `https://example.org/${post.id}` }));
  return livePublishAdapters(gateway, new FakeHttp().fetch, new FakeXReader(platform));
};

describe('D-151 the platforms the landing page may name', () => {
  it('D-151 lists exactly the platforms that have a publisher', () => {
    expect([...LIVE_PLATFORMS].sort()).toEqual(adapters().map((a) => a.platform).sort());
  });

  it('D-151 every one has a profile, so its name on the page is the sourced one', () => {
    for (const platform of LIVE_PLATFORMS) {
      expect(getProfile(platform)?.displayName, platform).toBeTruthy();
    }
  });

  it('D-151 a proven platform carries the day and the proof, and is one PostOnce publishes to', () => {
    for (const entry of PROVEN_ON_LIVE) {
      expect(LIVE_PLATFORMS).toContain(entry.platform);
      expect(entry.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.evidence.trim().length).toBeGreaterThan(10);
    }
    const names = PROVEN_ON_LIVE.map((e) => e.platform);
    expect(new Set(names).size).toBe(names.length);
  });

  it('D-151 only a proven platform is called working; the others are still being switched on', () => {
    const none = landingPlatforms([]);
    expect(none.working).toEqual([]);
    expect(none.building).toHaveLength(LIVE_PLATFORMS.length);

    const one = landingPlatforms([{ platform: 'bluesky', verifiedOn: '2026-12-24', evidence: 'https://bsky.app/profile/example/post/abc' }]);
    expect(one.working).toEqual(['Bluesky']);
    expect(one.building).not.toContain('Bluesky');
    expect(one.building).toHaveLength(LIVE_PLATFORMS.length - 1);
  });

  it('D-151 never names a platform without a publisher, proven or not', () => {
    const forged = landingPlatforms([{ platform: 'instagram' as never, verifiedOn: '2026-12-24', evidence: 'not a platform PostOnce publishes to' }]);
    expect(forged.working).toEqual([]);
    expect([...forged.working, ...forged.building].join(' ')).not.toMatch(/instagram|tiktok|facebook|youtube|pinterest|threads/i);
  });
});
