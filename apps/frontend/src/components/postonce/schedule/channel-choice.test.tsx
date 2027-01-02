import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ScheduleChannelItem } from './schedule';
import { ChannelChoice } from './channel-choice.component';

const channel: ScheduleChannelItem = {
  id: 'c1', name: 'treegens', picture: null, platform: 'x', platformName: 'X', canPublish: true, ready: true,
  fold: { chars: null, lines: null }, mediaFormats: [], posting: false, ownPosts: false, bestPosts: false, seenBy: null,
};
const html = (over: Partial<ScheduleChannelItem> = {}) => renderToStaticMarkup(<ChannelChoice channel={{ ...channel, ...over }} checked={false} onChange={() => undefined} />);

describe('AR-3.6 the channels on the Schedule screen say what they can do', () => {
  it('AR-3.6 a channel without a publisher cannot be ticked and says so in words', () => {
    const out = html({ canPublish: false, seenBy: 'Only you can see your Pins for now' });
    expect(out).toMatch(/disabled/);
    expect(out).toMatch(/cannot post here yet/);
  });

  it('AR-3.6 a channel whose posts only the owner sees can be ticked and says so', () => {
    const out = html({ seenBy: 'Only you can see your posts for now' });
    expect(out).not.toMatch(/disabled/);
    expect(out).toContain('Only you can see your posts for now');
  });

  it('AR-3.6 a channel that must be connected again says so', () => {
    expect(html({ ready: false })).toMatch(/disabled.*Reconnect this channel first/);
  });

  it('AR-3.6 a channel that simply works has no note', () => {
    expect(html().match(/<span/g)).toHaveLength(2);
  });
});
