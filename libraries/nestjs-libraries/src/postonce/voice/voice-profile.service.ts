import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { VoiceRules } from '../validators/types';
import { ownerVoiceProfile, type VoiceProfileInput } from './voice-profile';
import { VoiceProfileRepository } from './voice-profile.repository';

const Rules = z.object({
  bannedChars: z.array(z.object({ char: z.string(), name: z.string() })),
  bannedPhrases: z.array(z.object({ phrase: z.string(), replacement: z.string().optional() })),
});
const Lines = z.array(z.string());

export class VoiceProfileError extends Error {}

/**
 * The workspace voice profile the caption engine and the schedule checks read (AR-8.1).
 * Seeded from the owner's brief until the workspace saves its own.
 */
@Injectable()
export class VoiceProfileService {
  constructor(private _repository: VoiceProfileRepository) {}

  async get(organizationId: string): Promise<VoiceProfileInput> {
    const row = await this._repository.get(organizationId);
    if (!row) return ownerVoiceProfile;
    const rules = Rules.safeParse(row.rules);
    const examples = Lines.safeParse(row.examples);
    return {
      // a row that cannot be read keeps the seed rules: dropping them would let an em dash through
      rules: rules.success ? (rules.data as VoiceRules) : ownerVoiceProfile.rules,
      tone: row.tone ?? [],
      examples: examples.success ? examples.data : [],
    };
  }

  async update(organizationId: string, input: VoiceProfileInput): Promise<VoiceProfileInput> {
    const clean = (l: string[]) => l.map((s) => s.trim()).filter(Boolean);
    const bannedChars = input.rules.bannedChars.filter((c) => c.char !== '');
    const odd = bannedChars.find((c) => [...c.char].length !== 1);
    if (odd) throw new VoiceProfileError(`"${odd.char}" is not one character. List each banned character on its own.`);
    const profile: VoiceProfileInput = {
      rules: {
        bannedChars: bannedChars.map((c) => ({ char: c.char, name: c.name.trim() || c.char })),
        bannedPhrases: input.rules.bannedPhrases
          .filter((p) => p.phrase.trim())
          .map((p) => ({ phrase: p.phrase.trim(), ...(p.replacement?.trim() ? { replacement: p.replacement.trim() } : {}) })),
      },
      tone: clean(input.tone),
      examples: clean(input.examples),
    };
    await this._repository.save(organizationId, profile);
    return profile;
  }
}
