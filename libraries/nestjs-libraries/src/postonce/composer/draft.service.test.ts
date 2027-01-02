import { describe, expect, it } from 'vitest';
import { ownerVoiceProfile } from '../voice/voice-profile';
import { DraftService } from './draft.service';
import type { DraftInput } from './draft.repository';
import { ScheduleService } from './schedule.service';

const channel = (id: string, platform: string, name: string) => ({ id, platform, name, picture: null, disabled: false, refreshNeeded: false, inBetweenSteps: false });
const mine = [channel('bs', 'bluesky', 'grove'), channel('ig', 'instagram', 'grove.pics')];
const draft: DraftInput = { localTime: '2099-01-01T09:00', timeZone: 'Europe/London', masterCaption: 'Hi', mediaIds: [], variants: [{ integrationId: 'bs', caption: 'Hi' }] };

function service(have = 0) {
  const saved: DraftInput[] = [];
  const channels = { channels: async (org: string, ids?: string[]) => (org === 'org_a' ? mine.filter((c) => !ids || ids.includes(c.id)) : []) };
  const adapters = { get: (p: string) => (p === 'bluesky' ? {} : { mediaFormats: ['image'] }), displayName: (p: string) => ({ bluesky: 'Bluesky', instagram: 'Instagram' })[p] ?? p };
  const repo = {
    count: async () => have,
    create: async (_org: string, _user: string, drafts: DraftInput[]) => (saved.push(...drafts), drafts.map((_, n) => `d${n}`)),
    update: async (_org: string, id: string) => id === 'd1',
    remove: async (_org: string, id: string) => id === 'd1',
    list: async () => [
      {
        id: 'd1', masterCaption: 'Hi', localTime: '2099-01-01T09:00', timeZone: 'UTC', brief: { mediaIds: ['f1', 'f2'] },
        variants: [{ integrationId: 'bs', fields: { caption: 'Hi', choices: null }, locked: false, integration: { name: 'grove', providerIdentifier: 'bluesky', deletedAt: new Date() } }],
      },
    ],
  };
  const files = { files: async (_org: string, ids: string[]) => ids.filter((id) => id === 'f2').map((id) => ({ id, path: `/${id}.png` })) };
  const schedule = new ScheduleService(channels as never, adapters as never, { get: async () => ownerVoiceProfile } as never, { forOrganization: async () => () => ({ handles: [], knownHandles: null }) } as never, {} as never, {} as never);
  return { s: new DraftService(repo as never, schedule, channels as never, files as never, adapters as never), saved };
}
const csv = (...lines: string[]) => ['date,time,channel,text', ...lines].join('\n');

describe('D-226 drafts', () => {
  it('AR-0.1 a draft names only channels of the workspace, each once', async () => {
    const { s, saved } = service();
    await expect(s.create('org_b', 'u', draft)).rejects.toThrow(/not one of your channels/);
    await expect(s.create('org_a', 'u', { ...draft, variants: [...draft.variants, ...draft.variants] })).rejects.toThrow();
    expect(saved).toEqual([]);
    await expect(s.create('org_a', 'u', { ...draft, variants: [] })).resolves.toEqual({ id: 'd0' });
  });

  it('D-226 a draft that was scheduled or deleted meanwhile is refused, and the number of drafts is capped', async () => {
    const { s } = service();
    await expect(s.update('org_a', 'gone', draft)).rejects.toThrow(/changed, scheduled or deleted/);
    await expect(s.remove('org_a', 'gone')).rejects.toThrow(/changed, scheduled or deleted/);
    await expect(service(500).s.create('org_a', 'u', draft)).rejects.toThrow(/up to 500 drafts/);
  });

  it('D-226 the list says when a file or a channel of the draft is gone', async () => {
    const [d] = await service().s.list('org_a');
    expect(d).toMatchObject({ missingFiles: 1, media: [{ id: 'f2' }] });
    expect(d.variants[0]).toMatchObject({ connected: false, platformName: 'Bluesky', caption: 'Hi' });
  });
});

describe('D-226 posts from a table become drafts', () => {
  const good = '2099-01-01,09:00,Bluesky,Morning ride.';
  const long = `2099-01-01,10:00,Bluesky,${'x'.repeat(301)}`;
  const past = '2020-01-01,09:00,Bluesky,Too late.';

  it('D-226 the rows go through the checks of a new post, and nothing is saved by looking', async () => {
    const { s, saved } = service();
    const { rows } = await s.checkTable('org_a', csv(good, long, past, '2099-01-01,09:00,Instagram,Hi'), 'Europe/London');
    expect(rows.map((r) => r.errors.length > 0)).toEqual([false, true, true, true]);
    expect(rows[2].errors.join(' ')).toMatch(/already passed/);
    expect(rows[3].errors.join(' ')).toMatch(/picture or a video/);
    expect(rows[0]).not.toHaveProperty('post');
    expect(saved).toEqual([]);
  });

  it('D-226 a time zone nobody knows is an error on every row', async () => {
    const { rows } = await service().s.checkTable('org_a', csv(good), 'Mars/Base');
    expect(rows[0].errors.join(' ')).toMatch(/not a time zone/);
  });

  it('D-226 only the chosen good rows are saved, as drafts with the text as written', async () => {
    const { s, saved } = service();
    await expect(s.saveTable('org_a', 'u', csv(good, long), 'Europe/London', [2])).resolves.toEqual({ saved: 1 });
    expect(saved).toEqual([{ localTime: '2099-01-01T09:00', timeZone: 'Europe/London', masterCaption: 'Morning ride.', mediaIds: [], variants: [{ integrationId: 'bs', caption: 'Morning ride.' }] }]);
  });

  it('D-226 when one chosen row is no longer good, nothing is saved', async () => {
    const { s, saved } = service();
    await expect(s.saveTable('org_a', 'u', csv(good, long), 'Europe/London', [2, 3])).rejects.toMatchObject({ status: 422 });
    await expect(s.saveTable('org_a', 'u', csv(good), 'Europe/London', [9])).rejects.toMatchObject({ status: 422 });
    expect(saved).toEqual([]);
  });
});
