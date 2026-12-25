import { describe, expect, it } from 'vitest';
import { approvalHash, approvedContentOf } from '../publishing/approval';
import { getProfile } from '../profiles';
import { planSchedule, POST_IMAGE, POST_SETTINGS, type ScheduleChannel, type ScheduleInput } from './schedule.plan';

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
    const plan = planSchedule({ ...input([v('bs', 'Hi.')]), mediaIds: ['m1'] }, channels, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.problems.join(' ')).toMatch(/cannot post pictures or video yet/);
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
