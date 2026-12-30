import { beforeAll, describe, expect, it, vi } from 'vitest';
import { channelNotes, seenByNote } from './channel-notes';

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = async (path: string) => import(/* @vite-ignore */ path);

describe('AR-3.6 a connected channel does not promise more than it does', () => {
  it('AR-3.6 Pinterest: only the owner sees the Pins, and Schedule cannot post there', () => {
    expect(channelNotes('pinterest')).toEqual(['Only you can see your Pins for now', 'Not in Schedule yet']);
  });

  it('AR-3.6 TikTok: only the owner sees the posts, until the audit', () => {
    expect(channelNotes('tiktok')).toEqual(['Only you can see your posts for now']);
  });

  it('AR-3.6 a platform where everyone sees the posts and Schedule can post has no note', () => {
    expect(channelNotes('mastodon')).toEqual([]);
    expect(seenByNote('mastodon')).toBeNull();
  });

  it('AR-3.6 a platform we have no profile for is still named as not in Schedule', () => {
    expect(channelNotes('dribbble')).toEqual(['Not in Schedule yet']);
  });

  describe('the list of platforms to connect', () => {
    let list: { identifier: string; notes?: string[] }[];
    beforeAll(async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { IntegrationManager } = await load('../../integrations/integration.manager');
      list = (await new IntegrationManager().getAllIntegrations()).social;
    }, 120000);

    it('AR-3.6 carries the notes of every platform', () => {
      expect(list.length).toBeGreaterThan(10);
      for (const p of list) expect(p.notes).toEqual(channelNotes(p.identifier));
    });
  });
});
