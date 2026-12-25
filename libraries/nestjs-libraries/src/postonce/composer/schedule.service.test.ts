import { describe, expect, it } from 'vitest';
import { ScheduleService } from './schedule.service';
import { ownerVoiceProfile, type VoiceProfileInput } from '../voice/voice-profile';

const voiceOf = (calls: { voice: VoiceProfileInput }) => calls.voice;
import { POST_IMAGE, POST_SETTINGS, type ScheduleChannel } from './schedule.plan';
import { approvalHash, approvedContentOf } from '../publishing/approval';

const channel: ScheduleChannel & { picture: null } = {
  id: 'bs',
  platform: 'bluesky',
  name: 'Bluesky account',
  picture: null,
  disabled: false,
  refreshNeeded: false,
  inBetweenSteps: false,
};
const body = (caption = 'Morning ride.') => ({
  localTime: '2099-01-01T09:00',
  timeZone: 'Europe/London',
  variants: [{ integrationId: 'bs', caption, confirmations: [], approvedHash: approvalHash(approvedContentOf({ content: caption, image: POST_IMAGE, settings: POST_SETTINGS })) }],
});

function service(createResult: unknown) {
  const calls = { channels: [] as string[], create: 0, voice: ownerVoiceProfile as VoiceProfileInput };
  const repo = {
    channels: async (org: string) => {
      calls.channels.push(org);
      return org === 'org_a' ? [channel] : [];
    },
    create: async () => {
      calls.create++;
      return createResult;
    },
  };
  const adapters = { get: (p: string) => (p === 'bluesky' ? {} : undefined), displayName: (p: string) => p };
    const voice = { get: async () => voiceOf(calls) };
  const handles = { forOrganization: async () => () => ({ handles: [], knownHandles: null }) };
  return { s: new ScheduleService(repo as never, adapters as never, voice as never, handles as never), calls };
}

describe('ScheduleService', () => {
  it('AR-2.3 the same text on the same channel at the same time is scheduled once, even if Schedule is pressed twice', async () => {
    const { s } = service(null);
    const r = await s.schedule('org_a', 'user_1', body());
    expect(r.created).toBeNull();
    expect(r.plan.ok).toBe(false);
    expect(r.plan.problems.join(' ')).toMatch(/already scheduled/);
  });

  it('AR-0.1 channels are looked up in the caller organization only, and nothing is written for another organization', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [] });
    const r = await s.schedule('org_b', 'user_1', body());
    expect(calls.channels).toEqual(['org_b']);
    expect(r.created).toBeNull();
    expect(calls.create).toBe(0);
  });

  it('nothing is written when a check fails', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [] });
    const r = await s.schedule('org_a', 'user_1', body('x'.repeat(301)));
    expect(r.created).toBeNull();
    expect(calls.create).toBe(0);
  });

  it('writes once when every check passes', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [{ id: 't', integrationId: 'bs' }] });
    const r = await s.schedule('org_a', 'user_1', body());
    expect(r.created).toEqual({ composedPostId: 'c', targets: [{ id: 't', integrationId: 'bs' }] });
    expect(calls.create).toBe(1);
  });

  it('AR-8.1 the checks use the workspace voice profile, not the seed', async () => {
    const { s, calls } = service({ composedPostId: 'c', targets: [] });
    calls.voice = { ...ownerVoiceProfile, rules: { bannedChars: [], bannedPhrases: [{ phrase: 'ride' }] } };
    const r = await s.check('org_a', body('Morning ride.'));
    expect(r.ok).toBe(false);
    expect(r.variants[0].issues.some((i) => i.ruleId === 'AR-8.6')).toBe(true);
  });
});

describe('D-163 the list says whether a waiting post is being tried again, and why', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'tgt_1',
    state: 'scheduled',
    dueAt: new Date('2027-01-15T09:00:00Z'),
    retryAt: null,
    attemptCount: 0,
    timeZone: 'Europe/London',
    localTime: '2027-01-15T09:00',
    permalink: null,
    verifiedAt: null,
    integration: { name: 'Shop', picture: null, providerIdentifier: 'bluesky' },
    variant: { fields: { caption: 'Hello' }, costEstimateUsd: 0 },
    attempts: [],
    externalId: null,
    _count: { attempts: 0 },
    ...over,
  });
  const listOf = async (rows: unknown[]) => {
    const adapters = { get: () => ({}), displayName: (p: string) => p };
    return new ScheduleService({ list: async () => rows } as never, adapters as never, {} as never, {} as never).list('org_a');
  };
  const retryAt = new Date('2027-01-15T09:05:00Z');

  it('AR-2.9 a post waiting after an error that is retried by itself says "automatic"', async () => {
    const [item] = await listOf([row({ retryAt, attemptCount: 1, attempts: [{ reason: 'Bluesky had a problem on its side (error 503).', userHint: null }] })]);
    expect(item).toMatchObject({ retry: 'automatic', reason: 'Bluesky had a problem on its side (error 503).' });
  });

  it('AR-2.8 a post the owner sent back with Retry says "now", so the screen does not repeat the old reason as if it still held', async () => {
    const [item] = await listOf([row({ retryAt, attemptCount: 0, attempts: [{ reason: 'The connection to Bluesky needs to be renewed.', userHint: null }] })]);
    expect(item.retry).toBe('now');
  });

  it('AR-2.8 that holds after the automatic tries ran out too: the owner pressing Retry is not "by itself"', async () => {
    // Retry sets the try count back to zero; the last attempt on file is still the fifth automatic one
    const [item] = await listOf([row({ retryAt, attemptCount: 0, attempts: [{ reason: 'Bluesky asked Be Everywhere to slow down. Be Everywhere tried 5 times.', userHint: null }] })]);
    expect(item.retry).toBe('now');
  });

  it('AR-2.8 a post that waits for its first try, or is no longer waiting, is not being tried again', async () => {
    const items = await listOf([
      row({}),
      row({ state: 'preflight_passed' }),
      row({ state: 'failed', retryAt, attemptCount: 5, attempts: [{ reason: 'x', userHint: null }] }),
      row({ state: 'verified', retryAt, attemptCount: 1 }),
    ]);
    expect(items.map((i) => i.retry)).toEqual([null, null, null, null]);
  });

  it('AR-2.13 the list says when an earlier try may be live, so cancelling can warn', async () => {
    const items = await listOf([row({}), row({ _count: { attempts: 1 } }), row({ externalId: 'at://post' })]);
    expect(items.map((i) => i.mayBeLive)).toEqual([false, true, true]);
  });
});
