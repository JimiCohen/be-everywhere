import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryBriefCache } from '../captions/brief';
import { RecordedLlm, type Recording } from '../captions/llm/recorded.llm';
import { jpeg } from '../validators/test-helpers';
import { ownerVoiceProfile, type VoiceProfileInput } from '../voice/voice-profile';
import { ComposeService, type ComposeInput } from './compose.service';

const MASTER = 'We planted 1,200 trees in Kenya this spring. Proud of this team.';
const BRIEF: Recording = {
  stage: 'brief',
  reply: JSON.stringify({ summary: 'Spring planting in Kenya', facts: ['1,200 trees planted in Kenya this spring'], claims: [], names: ['Kenya'], quotes: [] }),
};
const CLEAN = '{"additions":[]}';
const xReply = (caption: string) => JSON.stringify({ caption, fields: {}, explanation: ['X-2: one tight line under 240.', 'X-4: no hashtags.'] });
const bsReply = (caption: string) => JSON.stringify({ caption, fields: {}, explanation: ['BS-1: short and plain.', 'BS-2: no hashtags.'] });

const channel = (id: string, platform: string) => ({ id, platform, name: `${platform} account`, picture: null, disabled: false, refreshNeeded: false, inBetweenSteps: false });
const CHANNELS = [channel('x1', 'x'), channel('bs1', 'bluesky'), channel('ma1', 'mastodon'), channel('ig1', 'instagram')];

interface Opts {
  llm?: RecordedLlm | null;
  voice?: VoiceProfileInput;
  handles?: { label: string; platform: string; handle: string }[];
  media?: { id: string; type: string; alt: string | null; renditions: { platform: string; format: string; status: string; probe: unknown; publicUrl: string | null }[] }[];
}

function setup(o: Opts = {}) {
  const calls = { channelsOrg: [] as string[], mediaOrg: [] as string[], briefOrg: [] as string[] };
  const cache = new MemoryBriefCache();
  const s = new ComposeService(
    {
      channels: async (org: string) => {
        calls.channelsOrg.push(org);
        return org === 'org_a' ? CHANNELS : [];
      },
    } as never,
    { get: (p: string) => (['x', 'bluesky', 'mastodon'].includes(p) ? {} : undefined) } as never,
    { get: async () => o.voice ?? ownerVoiceProfile } as never,
    {
      forOrganization: async () => (platform: string) => {
        const rows = o.handles ?? [];
        const mine = rows.filter((r) => r.platform === platform);
        return { handles: mine.map((r) => ({ label: r.label, handle: `@${r.handle}` })), knownHandles: rows.length ? new Set(mine.map((r) => r.handle.toLowerCase())) : null };
      },
    } as never,
    {
      forOrganization: (org: string) => {
        calls.briefOrg.push(org);
        return cache;
      },
    } as never,
    {
      brandFacts: async () => [],
      media: async (org: string) => {
        calls.mediaOrg.push(org);
        return o.media ?? [];
      },
    } as never,
    { client: () => (o.llm === undefined ? null : o.llm), available: () => !!o.llm } as never,
  );
  return { s, calls };
}

const body = (channels: ComposeInput['channels'], over: Partial<ComposeInput> = {}): ComposeInput => ({ masterCaption: MASTER, channels, ...over });

afterEach(() => void vi.unstubAllEnvs());

describe('Compose: one master caption, a native version per channel (Phase 2b)', () => {
  it('AR-8.2 without the AI key the screen is told plainly and nothing is made up', async () => {
    vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', 'org_owner');
    const { s } = setup({ llm: null });
    expect(s.status('org_owner')).toEqual({ ai: false, message: expect.stringMatching(/need the AI key/), filesOff: null });
    await expect(s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }]))).rejects.toThrow(/need the AI key/);
  });

  it('D-227 a customer whose uploads are off is told so, and is offered no picture, whatever the storage is', async () => {
    vi.stubEnv('POSTONCE_OWNER_WORKSPACE_ID', 'org_owner');
    const { s } = setup({ llm: null });
    expect(s.status('org_customer').filesOff).toMatch(/text only for now/);
    expect(s.status('org_owner').filesOff).toBeNull();
  });

  it('ALL-1 / AR-8.1 every selected channel gets its own generation from the workspace voice, with status, explanation and fidelity', async () => {
    const llm = new RecordedLlm([
      BRIEF,
      { stage: 'generate', tag: 'x', reply: xReply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', tag: 'x', reply: CLEAN },
      { stage: 'generate', tag: 'bluesky', reply: bsReply('This spring we planted 1,200 trees in Kenya. So proud of this team.') },
      { stage: 'fidelity', tag: 'bluesky', reply: CLEAN },
    ]);
    const voice = { ...ownerVoiceProfile, tone: ['Dry and short.'] };
    const { s } = setup({ llm, voice });
    const r = await s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }, { integrationId: 'bs1', regenerate: true }]));
    expect(r.variants.map((v) => [v.integrationId, v.status])).toEqual([
      ['x1', 'ready'],
      ['bs1', 'ready'],
    ]);
    expect(r.variants[0]).toMatchObject({ platform: 'x', format: 'text', caption: '1,200 trees in Kenya this spring.' });
    expect(r.variants[0].explanation[0]).toMatch(/^X-2/);
    expect(r.variants[0].fidelity).toMatchObject({ ok: true, unchecked: false });
    expect(llm.calls.find((c) => c.stage === 'generate')!.messages[0].content).toContain('Dry and short.');
    expect(llm.unused).toEqual([]);
  });

  it('ALL-1 a locked version is not regenerated and the others must not mirror it', async () => {
    const llm = new RecordedLlm([
      BRIEF,
      { stage: 'generate', tag: 'bluesky', reply: bsReply('This spring we planted 1,200 trees in Kenya. So proud of this team.') },
      { stage: 'fidelity', tag: 'bluesky', reply: CLEAN },
    ]);
    const { s } = setup({ llm });
    const r = await s.adapt('org_a', body([{ integrationId: 'x1', regenerate: false, caption: 'Locked X text about 1,200 trees.' }, { integrationId: 'bs1', regenerate: true }]));
    expect(r.variants.map((v) => v.integrationId)).toEqual(['bs1']);
    expect(llm.calls.find((c) => c.stage === 'generate')!.messages[1].content).toContain('[x] Locked X text about 1,200 trees.');
  });

  it('caption rule: the brief is read once per master post and cached for the organization', async () => {
    const llm = new RecordedLlm([
      BRIEF,
      { stage: 'generate', tag: 'x', reply: xReply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', tag: 'x', reply: CLEAN },
      { stage: 'generate', tag: 'x', reply: xReply('This spring: 1,200 trees in Kenya.') },
      { stage: 'fidelity', tag: 'x', reply: CLEAN },
    ]);
    const { s, calls } = setup({ llm });
    await s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }]));
    await s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }]));
    expect(llm.calls.filter((c) => c.stage === 'brief')).toHaveLength(1);
    expect(calls.briefOrg).toEqual(['org_a', 'org_a']);
  });

  it('AR-0.1 channels from another organization are refused, nothing is generated', async () => {
    const llm = new RecordedLlm([]);
    const { s, calls } = setup({ llm });
    await expect(s.adapt('org_b', body([{ integrationId: 'x1', regenerate: true }]))).rejects.toThrow(/not one of your channels/);
    expect(calls.channelsOrg).toEqual(['org_b']);
    expect(llm.calls).toEqual([]);
  });

  it('no playbook, no adapter: a channel without a playbook says so and is left for the owner to write, with no model call', async () => {
    const llm = new RecordedLlm([BRIEF]);
    const { s } = setup({ llm });
    const r = await s.adapt('org_a', body([{ integrationId: 'ma1', regenerate: true }]));
    expect(r.variants[0]).toMatchObject({ integrationId: 'ma1', status: 'needs_attention', caption: '' });
    expect(r.variants[0].issues[0].message).toMatch(/Write this version yourself/);
    expect(llm.calls.filter((c) => c.stage === 'generate')).toEqual([]);
  });

  it('a platform without a live publisher gets no version and no model call, and the other channels still get theirs', async () => {
    const llm = new RecordedLlm([BRIEF, { stage: 'generate', tag: 'x', reply: xReply('1,200 trees in Kenya this spring.') }, { stage: 'fidelity', tag: 'x', reply: CLEAN }]);
    const { s } = setup({ llm });
    const r = await s.adapt('org_a', body([{ integrationId: 'ig1', regenerate: true }, { integrationId: 'x1', regenerate: true }]));
    expect(r.variants.map((v) => [v.integrationId, v.status])).toEqual([
      ['ig1', 'needs_attention'],
      ['x1', 'ready'],
    ]);
    expect(r.variants[0].issues[0].message).toMatch(/cannot publish/);
    expect(llm.calls.some((c) => c.tag === 'instagram')).toBe(false);
  });

  it('AR-2.3 the same channel twice is refused, and a second adapt while one runs is refused, so nothing is paid for twice', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = new RecordedLlm([BRIEF, { stage: 'generate', tag: 'x', reply: xReply('1,200 trees in Kenya this spring.') }, { stage: 'fidelity', tag: 'x', reply: CLEAN }]);
    const complete = slow.complete.bind(slow);
    slow.complete = async (req) => {
      await gate;
      return complete(req);
    };
    const { s } = setup({ llm: slow });
    await expect(s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }, { integrationId: 'x1', regenerate: true }]))).rejects.toThrow(/twice/);
    const first = s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }]));
    await expect(s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }]))).rejects.toThrow(/already being written/);
    release();
    await first;
  });

  it('AR-8.5 a model failure reaches the screen as plain words, not the provider error text', async () => {
    const llm = new RecordedLlm([]);
    llm.complete = async () => {
      throw new Error('upstream said: internal detail 123');
    };
    const { s } = setup({ llm });
    const err = await s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }])).catch((e) => e);
    expect(err.message).toMatch(/could not write the versions just now/);
    expect(err.message).not.toMatch(/internal detail/);
  });

  it('ALL-3 the handle map feeds the prompt and the known handles: a handle mapped only for X is blocked on Bluesky', async () => {
    const master = 'Big thanks to Tim for the 1,200 trees in Kenya.';
    const llm = new RecordedLlm([
      { stage: 'brief', reply: JSON.stringify({ summary: 'Thanks to Tim', facts: ['1,200 trees in Kenya'], claims: [], names: ['Tim', 'Kenya'], quotes: [] }) },
      { stage: 'generate', tag: 'bluesky', reply: bsReply('Big thanks to @TimOnX for the 1,200 trees in Kenya.') },
      { stage: 'repair', tag: 'bluesky', reply: bsReply('Big thanks to @TimOnX for the 1,200 trees in Kenya.') },
      { stage: 'repair', tag: 'bluesky', reply: bsReply('Big thanks to @TimOnX for the 1,200 trees in Kenya.') },
      { stage: 'repair', tag: 'bluesky', reply: bsReply('Big thanks to @TimOnX for the 1,200 trees in Kenya.') },
    ]);
    const { s } = setup({ llm, handles: [{ label: 'Tim', platform: 'x', handle: 'TimOnX' }] });
    const r = await s.adapt('org_a', body([{ integrationId: 'bs1', regenerate: true }], { masterCaption: master }));
    expect(r.variants[0].status).toBe('needs_attention');
    expect(r.variants[0].issues.some((i) => /not a known account/.test(i.message))).toBe(true);
  });

  it('AR-4.7 media: the platform rendition probe goes to generation and its URL to the preview; without one the owner is told to build it', async () => {
    const info = jpeg();
    const media = [
      {
        id: 'm1',
        type: 'image',
        alt: 'Volunteers planting',
        renditions: [{ platform: 'x', format: 'image', status: 'completed', probe: { info }, publicUrl: 'https://cdn.example/x.jpg' }],
      },
    ];
    const llm = new RecordedLlm([
      BRIEF,
      { stage: 'generate', tag: 'x', reply: xReply('1,200 trees in Kenya this spring.') },
      { stage: 'fidelity', tag: 'x', reply: CLEAN },
    ]);
    const { s, calls } = setup({ llm, media });
    const r = await s.adapt('org_a', body([{ integrationId: 'x1', regenerate: true }, { integrationId: 'bs1', regenerate: true }], { mediaIds: ['m1'] }));
    expect(calls.mediaOrg).toEqual(['org_a']);
    const [x, bs] = r.variants;
    expect(x).toMatchObject({ format: 'image', media: [{ mediaId: 'm1', url: 'https://cdn.example/x.jpg', kind: 'image' }] });
    expect(llm.calls.find((c) => c.stage === 'generate' && c.tag === 'x')).toBeDefined();
    expect(bs.status).toBe('needs_attention');
    expect(bs.issues[0].message).toMatch(/Make the Bluesky version of your media first/);
    expect(llm.calls.some((c) => c.tag === 'bluesky')).toBe(false);
  });
});
