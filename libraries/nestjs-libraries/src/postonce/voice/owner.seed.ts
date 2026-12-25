import type { VoiceRules } from '../validators/types';

/**
 * The owner's fixed style rules, from the brief. Seeds the workspace voice profile;
 * the stored profile (Phase 2) is the source once it exists.
 */
export const ownerVoiceSeed: VoiceRules = {
  bannedChars: [
    { char: '—', name: 'em dash' },
    { char: '―', name: 'horizontal bar' },
  ],
  bannedPhrases: [{ phrase: 'Record Holder', replacement: 'Record Breaker' }],
};
