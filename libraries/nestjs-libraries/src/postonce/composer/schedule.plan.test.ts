import { describe, expect, it } from 'vitest';
import { approvalHash, approvedContentOf } from '../publishing/approval';
import { getProfile } from '../profiles';
import type { MediaRow } from './media.pick';
import { filesOff } from './media.pick';
import { planSchedule, POST_IMAGE, POST_SETTINGS, type PlanContext, type ScheduleChannel, type ScheduleInput } from './schedule.plan';

const now = new Date('2026-12-16T10:00:00Z');
const live = new Set(['bluesky', 'x', 'linkedin', 'mastodon', 'telegram']);
const ctx = { now, canPublish: (p: string) => live.has(p), voice: { bannedChars: [{ char: '—', name: 'em dash' }], bannedPhrases: [] } };

const channel = (id: string, platform: string, over: Partial<ScheduleChannel> = {}): ScheduleChannel => ({
  id,
  platform,
  name: `${platform} account`,
  disabled: false,
  refreshNeeded: false,
  inBetweenSteps: false,
  ...over,
});
const channels = [channel('bs', 'bluesky'), channel('x', 'x'), channel('li', 'linkedin'), channel('ma', 'mastodon'), channel('tg', 'telegram'), channel('ig', 'instagram')];

const input = (variants: ScheduleInput['variants'], localTime = '2026-12-17T09:30'): ScheduleInput => ({ localTime, timeZone: 'Europe/London', variants });
const hashOf = (caption: string) => approvalHash(approvedContentOf({ content: caption, image: POST_IMAGE, settings: POST_SETTINGS }));
const v = (integrationId: string, caption: string, confirmations: string[] = []) => ({ integrationId, caption, confirmations, approvedHash: hashOf(caption) });

const FILE = 'https://files.example/uploads/2026/12/16/tiktok-version.mp4';
/** a library video with its finished TikTok version */
const clip = (over: Partial<MediaRow> = {}, rendition: Record<string, unknown> = {}): MediaRow => ({
  id: 'm1',
  type: 'video',
  alt: null,
  renditions: [
    {
      platform: 'tiktok',
      format: 'video',
      status: 'completed',
      probe: { info: { kind: 'video', mime: 'video/mp4', bytes: 5_000_000, width: 1080, height: 1920, durationSec: 21, fps: 30, videoCodec: 'h264', audioCodec: 'aac' } },
      publicUrl: FILE,
      ...rendition,
    } as MediaRow['renditions'][number],
  ],
  ...over,
});

describe('planSchedule', () => {
  it('AR-5.3: the approval hash is the hash of the post row PostOnce will store and later re-check', () => {
    const plan = planSchedule(input([v('bs', 'Morning ride along the river.')]), channels, ctx);
    expect(plan.ok).toBe(true);
    const [p] = plan.variants;
    expect(p.contentHash).toBe(approvalHash(approvedContentOf({ content: 'Morning ride along the river.', image: POST_IMAGE, settings: POST_SETTINGS })));
  });

  it('AR-2.4: keeps the IANA zone and wall-clock time next to the computed instant', () => {
    const plan = planSchedule(input([v('ma', 'Hello Mastodon.')]), channels, ctx);
    expect(plan.schedule).toMatchObject({ timeZone: 'Europe/London', localTime: '2026-12-17T09:30' });
    expect(plan.schedule?.dueAt.toISOString()).toBe('2026-12-17T09:30:00.000Z');
  });

  it('refuses a time in the past or an unknown time zone, in plain words', () => {
    expect(planSchedule(input([v('bs', 'Hi.')], '2026-12-15T09:30'), channels, ctx).problems.join(' ')).toMatch(/already passed/);
    const bad = planSchedule({ ...input([v('bs', 'Hi.')]), timeZone: 'GMT+2' }, channels, ctx);
    expect(bad.ok).toBe(false);
    expect(bad.problems.join(' ')).toMatch(/time zone/i);
  });

  it('AR-0.1: a channel outside the organization is refused, not looked up elsewhere', () => {
    const plan = planSchedule(input([v('someone-else', 'Hi.')]), channels, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.problems.join(' ')).toMatch(/not one of your channels/);
  });

  it('refuses a platform without a live publisher instead of pretending to schedule it', () => {
    const plan = planSchedule(input([v('ig', 'Hi.')]), channels, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.problems.join(' ')).toMatch(/cannot publish to instagram account yet/);
  });

  it('refuses a turned-off channel or one that needs reconnecting', () => {
    const off = planSchedule(input([v('bs', 'Hi.')]), [channel('bs', 'bluesky', { disabled: true })], ctx);
    expect(off.problems.join(' ')).toMatch(/turned off/);
    const stale = planSchedule(input([v('bs', 'Hi.')]), [channel('bs', 'bluesky', { refreshNeeded: true })], ctx);
    expect(stale.problems.join(' ')).toMatch(/Reconnect/);
  });

  it('refuses the same channel twice in one post', () => {
    const plan = planSchedule(input([v('bs', 'One.'), v('bs', 'Two.')]), channels, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.problems.join(' ')).toMatch(/twice/);
  });

  it('AR-0.3: text over the platform limit blocks; it is never cut', () => {
    const long = 'a'.repeat(301);
    const plan = planSchedule(input([v('bs', long)]), channels, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.variants[0].caption).toBe(long);
    expect(plan.variants[0].issues.some((i) => i.severity === 'block')).toBe(true);
  });

  it('AR-8.6: the voice rules block an em dash', () => {
    const plan = planSchedule(input([v('ma', 'Fast — and fun.')]), channels, ctx);
    expect(plan.ok).toBe(false);
  });

  it('X-7: a link on X costs more and needs the owner to approve it explicitly', () => {
    const caption = 'New video is up https://example.com/v';
    const unapproved = planSchedule(input([v('x', caption)]), channels, ctx);
    expect(unapproved.ok).toBe(false);
    expect(unapproved.variants[0].unconfirmed).toContain('X-7');
    const approved = planSchedule(input([v('x', caption, ['X-7'])]), channels, ctx);
    expect(approved.ok).toBe(true);
    // the $0.20 URL post plus one Posts read to verify the permalink, both from profiles/x.json
    expect(approved.variants[0].costUsd).toBeCloseTo(0.205, 6);
  });

  it('X-7: a plain X post shows its cost with no approval needed', () => {
    const plan = planSchedule(input([v('x', 'Short and sweet.')]), channels, ctx);
    expect(plan.ok).toBe(true);
    expect(plan.variants[0].costUsd).toBeCloseTo(0.02, 6);
  });

  it('free platforms cost nothing', () => {
    const plan = planSchedule(input([v('bs', 'Hi.'), v('ma', 'Hi there.'), v('tg', 'Hello.'), v('li', 'Hello LinkedIn.')]), channels, ctx);
    expect(plan.ok).toBe(true);
    expect(plan.variants.map((p) => p.costUsd)).toEqual([0, 0, 0, 0]);
  });

  it('AR-0.2: an automatic change is listed and blocks until the owner edits the text, so the approved text is what posts', () => {
    const bluesky = getProfile('bluesky')!;
    const flat = { ...bluesky, caption: { ...bluesky.caption, newlinesPreserved: { ...bluesky.caption.newlinesPreserved!, value: false } } };
    const plan = planSchedule(input([v('bs', 'Line one\nLine two')]), channels, { ...ctx, profile: (p: string) => (p === 'bluesky' ? flat : getProfile(p)) });
    expect(plan.ok).toBe(false);
    expect(plan.variants[0].changes[0].description).toMatch(/Line breaks/);
    expect(plan.variants[0].caption).toBe('Line one\nLine two');
    expect(plan.variants[0].issues.some((i) => i.ruleId === 'AR-0.2' && i.severity === 'block')).toBe(true);
  });

  it('a confirmation that was not asked for approves nothing', () => {
    const plan = planSchedule(input([v('bs', 'Hi.', ['X-7'])]), channels, ctx);
    expect(plan.ok).toBe(true);
    expect(plan.variants[0].unconfirmed).toEqual([]);
    expect(plan.variants[0].confirmed).toEqual([]);
  });

  it('AR-5.3: text changed after the owner approved it is refused until it is approved again', () => {
    const plan = planSchedule(input([{ ...v('bs', 'Morning ride.'), approvedHash: hashOf('Evening ride.') }]), channels, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.variants[0].issues.find((i) => i.ruleId === 'AR-5.3')?.message).toMatch(/approve it again/);
  });

  it('AR-5.3: a variant with no approval is not scheduled', () => {
    const plan = planSchedule(input([{ ...v('bs', 'Morning ride.'), approvedHash: undefined }]), channels, { ...ctx, requireApproval: true });
    expect(plan.ok).toBe(false);
    expect(plan.variants[0].issues.some((i) => i.ruleId === 'AR-5.3' && i.severity === 'block')).toBe(true);
  });

  it('AR-0.3: a post with media is refused in plain words, never posted as text with the media dropped', () => {
    const plan = planSchedule({ ...input([v('bs', 'Hi.')]), mediaIds: ['m1'] }, channels, { ...ctx, media: [clip()] });
    expect(plan.ok).toBe(false);
    expect(plan.problems).toEqual(['Be Everywhere cannot post pictures or video to bluesky account yet. Take it out of this post, or remove the media.']);
  });

  it('ALL-3: a handle the map does not know on that platform is blocked at Schedule too, not only when adapting', () => {
    const known = (p: string) => (p === 'bluesky' ? new Set(['tim.bsky.social']) : new Set<string>());
    const foreign = planSchedule(input([v('bs', 'Thanks @TimOnX for the help.')]), channels, { ...ctx, knownHandles: known });
    expect(foreign.ok).toBe(false);
    expect(foreign.variants[0].issues.some((i) => /not a known account/.test(i.message))).toBe(true);
    const mapped = planSchedule(input([v('bs', 'Thanks @tim.bsky.social for the help.')]), channels, { ...ctx, knownHandles: known });
    expect(mapped.ok).toBe(true);
  });

  it('needs at least one channel', () => {
    const plan = planSchedule(input([]), channels, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.problems.join(' ')).toMatch(/at least one channel/);
  });
});

describe('D-182 a post with a finished video', () => {
  const all = [...channels, channel('tt', 'tiktok')];
  const SETTINGS = { privacy_level: 'SELF_ONLY', comment: false };
  const tt: PlanContext = {
    ...ctx,
    canPublish: (p) => live.has(p) || p === 'tiktok',
    mediaFormats: (p) => (p === 'tiktok' ? ['video'] : undefined),
    media: [clip()],
    posting: new Map([['tt', { settings: SETTINGS, issues: [] }]]),
  };
  const post = (caption = 'Planting day in Kenya', approvedHash?: string): ScheduleInput => ({ ...input([{ integrationId: 'tt', caption, confirmations: [], approvedHash }]), mediaIds: ['m1'] });

  it('D-182 the finished TikTok version travels with the post, by its own file and not by the library ID', () => {
    const plan = planSchedule(post(), all, tt);
    expect(plan.problems).toEqual([]);
    expect(plan.ok).toBe(true);
    // with an ID, the library's own file would be sent in place of the one made and checked for the platform
    expect(plan.variants[0]).toMatchObject({ format: 'video', image: JSON.stringify([{ path: FILE }]), settings: JSON.stringify(SETTINGS) });
    // and the screen shows that very file before the owner approves
    expect(plan.variants[0].media).toEqual([{ mediaId: 'm1', kind: 'video', url: FILE }]);
  });

  it('AR-5.3 the approval covers the file and the choices, not only the text', () => {
    const [first] = planSchedule(post(), all, tt).variants;
    const row = { content: 'Planting day in Kenya', image: first.image, settings: first.settings };
    expect(first.contentHash).toBe(approvalHash(approvedContentOf(row)));
    const approved = post(undefined, first.contentHash);
    expect(planSchedule(approved, all, { ...tt, requireApproval: true }).ok).toBe(true);
    const changes: Partial<PlanContext>[] = [
      { media: [clip({}, { publicUrl: 'https://files.example/uploads/2026/12/16/another.mp4' })] },
      { media: [clip({ alt: 'People planting trees' })] },
      { posting: new Map([['tt', { settings: { ...SETTINGS, comment: true }, issues: [] }]]) },
    ];
    for (const over of changes) {
      const plan = planSchedule(approved, all, { ...tt, ...over, requireApproval: true });
      expect(plan.variants[0].issues.find((i) => i.ruleId === 'AR-5.3')?.message).toMatch(/approve it again/);
    }
  });

  it('TT-7 what the posting screen finds wrong stops the post', () => {
    const issue = { ruleId: 'TT-7', severity: 'block' as const, message: 'Choose who can view this video.' };
    const plan = planSchedule(post(), all, { ...tt, posting: new Map([['tt', { settings: {}, issues: [issue] }]]) });
    expect(plan.ok).toBe(false);
    expect(plan.variants[0].issues).toContainEqual(issue);
  });

  it('D-182 a platform that takes no text alone asks for its video, in plain words', () => {
    const plan = planSchedule({ ...post(), mediaIds: [] }, all, { ...tt, media: [] });
    expect(plan.ok).toBe(false);
    expect(plan.problems).toEqual(['tiktok account: TikTok does not take text alone. Add a video to your post.']);
  });

  it('AR-0.3 a picture, a version that is not made yet, or a file of someone else is refused, never left out silently', () => {
    const refused = (media: MediaRow[]) => planSchedule(post(), all, { ...tt, media }).problems.join(' ');
    expect(refused([clip({ type: 'image' })])).toMatch(/cannot post pictures to TikTok/);
    expect(refused([clip({}, { status: 'running' })])).toMatch(/Make the TikTok version of your media first/);
    expect(refused([clip({ renditions: [] })])).toMatch(/Make the TikTok version of your media first/);
    expect(refused([])).toMatch(/One of the media files is not in your library/);
  });

  it('D-210 where files cannot be sent from here, that is said, not "make the version first"', () => {
    const off = filesOff({ STORAGE_PROVIDER: 'local', FLY_PROCESS_GROUP: 'web' });
    const said = ['tiktok account: Pictures and video cannot be sent from Schedule yet.'];
    expect(planSchedule(post(), all, { ...tt, filesOff: off }).problems).toEqual(said);
    expect(planSchedule({ ...post(), mediaIds: [] }, all, { ...tt, media: [], filesOff: off }).problems).toEqual(said);
  });

  it('D-210 a bucket, or one machine for everything, can send files', () => {
    expect(filesOff({ STORAGE_PROVIDER: 'cloudflare', FLY_PROCESS_GROUP: 'web' })).toBeNull();
    expect(filesOff({ STORAGE_PROVIDER: 'local' })).toBeNull();
    expect(filesOff({ FLY_PROCESS_GROUP: 'worker' })).toMatch(/cannot be sent from Schedule yet/);
  });

  it('TT-1 two videos in one post are refused', () => {
    const plan = planSchedule({ ...post(), mediaIds: ['m1', 'm2'] }, all, { ...tt, media: [clip(), clip({ id: 'm2' })] });
    expect(plan.variants[0].issues.map((i) => i.message).join(' ')).toMatch(/at most 1 media item/);
  });

  it('AR-0.3 with a video, a text-only channel in the same post is named, so nothing goes out half', () => {
    const both = { ...post(), variants: [...post().variants, v('bs', 'Morning ride.')] };
    const plan = planSchedule(both, all, tt);
    expect(plan.ok).toBe(false);
    expect(plan.problems).toEqual(['Be Everywhere cannot post pictures or video to bluesky account yet. Take it out of this post, or remove the media.']);
  });

  it('TT-1 a caption is not required with a video', () => {
    expect(planSchedule(post(''), all, tt).ok).toBe(true);
  });
});

describe('IG-F what a post with pictures or video is on Instagram', () => {
  const FILE = 'https://files.example/uploads/2027/01/15/version.jpg';
  const picture = { kind: 'image' as const, mime: 'image/jpeg', bytes: 2048, width: 1080, height: 1350 };
  const reel = { kind: 'video' as const, mime: 'video/mp4', bytes: 2048, width: 1080, height: 1920, durationSec: 21, fps: 30, videoCodec: 'h264', audioCodec: 'aac' };
  const file = (id: string, format: string, info: typeof picture | typeof reel) =>
    ({ id, type: info.kind, alt: 'People planting trees', renditions: [{ platform: 'instagram', format, status: 'completed', probe: { info }, publicUrl: FILE }] }) as unknown as MediaRow;
  const plan = (media: MediaRow[]) =>
    planSchedule(
      { localTime: '2099-01-01T09:00', timeZone: 'UTC', mediaIds: media.map((m) => m.id), variants: [{ integrationId: 'ig', caption: 'Planting day in Kenya', confirmations: [] }] },
      [channel('ig', 'instagram')],
      {
        now: new Date('2027-01-01T00:00:00Z'),
        canPublish: () => true,
        mediaFormats: () => ['image', 'carousel', 'reel'],
        media,
        posting: new Map([['ig', { settings: { post_type: 'post' }, issues: [] }]]),
        accountTypes: () => ['business', 'creator'],
        voice: { bannedChars: [], bannedPhrases: [] },
      },
    );

  it('IG-F one picture is a picture, several are a carousel, a video is a Reel, and the account type is not asked for', () => {
    for (const [format, media] of [
      ['image', [file('a', 'image', picture)]],
      ['carousel', [file('a', 'carousel', picture), file('b', 'carousel', picture)]],
      ['reel', [file('a', 'reel', reel)]],
    ] as [string, MediaRow[]][]) {
      const p = plan(media);
      expect(p.problems, format).toEqual([]);
      expect(p.variants[0], format).toMatchObject({ format, ok: true, unconfirmed: [] });
    }
  });

  it('IG-F a carousel picture of another shape is stopped, because Instagram would cut it', () => {
    const p = plan([file('a', 'carousel', picture), file('b', 'carousel', { ...picture, height: 1080 })]);
    expect(p.ok).toBe(false);
    expect(p.variants[0].issues.map((i) => i.message).join(' ')).toMatch(/Item 2 has another shape than the first one, and Instagram would cut it/);
  });

  it('IG-F words alone are refused with what to add', () => {
    expect(plan([]).problems.join(' ')).toMatch(/does not take text alone. Add a picture or a video/);
  });

  it('IG-F two videos are refused', () => {
    expect(plan([file('a', 'reel', reel), file('b', 'reel', reel)]).ok).toBe(false);
  });
});
