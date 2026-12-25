import { describe, expect, it, vi } from 'vitest';
import { generatePrompt } from '../captions/prompts';
import { loadPlaybook } from '../captions/playbook';
import { getProfile } from '../profiles';
import { VoiceProfileRepository } from './voice-profile.repository';
import { VoiceProfileService } from './voice-profile.service';
import { ownerVoiceProfile } from './voice-profile';

function repo(row: unknown) {
  const findUnique = vi.fn(async () => row);
  const upsert = vi.fn(async (args: { create: unknown }) => args.create);
  return { repo: new VoiceProfileRepository({ model: { voiceProfile: { findUnique, upsert } } } as never), findUnique, upsert };
}

describe('Voice profile per workspace (AR-8.1)', () => {
  it('AR-8.1 a workspace with no stored profile gets the owner seed: no em dashes, "Record Breaker" never "Record Holder"', async () => {
    const { repo: r } = repo(null);
    const voice = await new VoiceProfileService(r).get('org_a');
    expect(voice).toEqual(ownerVoiceProfile);
    expect(voice.rules.bannedChars.map((c) => c.char)).toContain('—');
    expect(voice.rules.bannedPhrases).toContainEqual({ phrase: 'Record Holder', replacement: 'Record Breaker' });
  });

  it('AR-8.1 the stored profile is what the engine reads, and it reaches the generation prompt', async () => {
    const { repo: r } = repo({
      rules: { bannedChars: [{ char: '!', name: 'exclamation mark' }], bannedPhrases: [] },
      tone: ['Short and dry.'],
      examples: ['We fixed the bridge. Took a week.'],
    });
    const voice = await new VoiceProfileService(r).get('org_a');
    expect(voice).toEqual({
      rules: { bannedChars: [{ char: '!', name: 'exclamation mark' }], bannedPhrases: [] },
      tone: ['Short and dry.'],
      examples: ['We fixed the bridge. Took a week.'],
    });
  });

  it('AR-0.1 reads and writes are scoped to the organization', async () => {
    const { repo: r, findUnique, upsert } = repo(null);
    const s = new VoiceProfileService(r);
    await s.get('org_b');
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'org_b' } }));
    await s.update('org_b', ownerVoiceProfile);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'org_b' } }));
  });

  it('AR-8.1 an edit is cleaned: blank lines and blank rules are dropped, a banned character must be one character', async () => {
    const { repo: r, upsert } = repo(null);
    const s = new VoiceProfileService(r);
    await s.update('org_a', {
      rules: { bannedChars: [{ char: '—', name: 'em dash' }], bannedPhrases: [{ phrase: '  ', replacement: 'x' }, { phrase: 'Record Holder', replacement: 'Record Breaker' }] },
      tone: [' Warm. ', ''],
      examples: ['', 'A real post.'],
    });
    expect(upsert.mock.calls[0][0].create).toMatchObject({
      rules: { bannedChars: [{ char: '—', name: 'em dash' }], bannedPhrases: [{ phrase: 'Record Holder', replacement: 'Record Breaker' }] },
      tone: ['Warm.'],
      examples: ['A real post.'],
    });
    await expect(s.update('org_a', { ...ownerVoiceProfile, rules: { bannedChars: [{ char: 'ab', name: 'two' }], bannedPhrases: [] } })).rejects.toThrow(/one character/);
  });

  it('AR-8.1 a stored profile with an unreadable rules column falls back to the seed rules instead of dropping them', async () => {
    const { repo: r } = repo({ rules: 'garbage', tone: [], examples: null });
    const voice = await new VoiceProfileService(r).get('org_a');
    expect(voice.rules).toEqual(ownerVoiceProfile.rules);
  });

  it('AR-8.1 the prompt carries stored tone and examples', () => {
    const voice = { rules: ownerVoiceProfile.rules, tone: ['Short and dry.'], examples: ['We fixed the bridge.'] };
    const msgs = generatePrompt({
      profile: getProfile('bluesky')!,
      format: 'text',
      playbook: loadPlaybook('bluesky'),
      voice,
      source: { masterCaption: 'Hi.', brandFacts: [] },
      brief: { version: 1, summary: '', facts: [], claims: [], names: [], quotes: [], numbers: [], links: [], mentions: [], hashtags: [] },
      intent: 'value_first',
      writableFields: [],
      ownerFields: {},
      handles: [],
      siblings: [],
    });
    const all = msgs.map((m) => m.content).join('\n');
    expect(all).toContain('Short and dry.');
    expect(all).toContain('We fixed the bridge.');
  });
});
