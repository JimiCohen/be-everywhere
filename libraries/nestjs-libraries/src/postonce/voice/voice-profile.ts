import type { VoiceRules } from '../validators/types';
import { ownerVoiceSeed } from './owner.seed';

/**
 * A workspace's voice, injected into every generation (AR-8.1). `rules` is also enforced
 * in code after generation by the validators (AR-8.6).
 */
export interface VoiceProfileInput {
  rules: VoiceRules;
  /** plain-words tone notes */
  tone: string[];
  /** the owner's own past posts, used as style examples only, never as facts */
  examples: string[];
}

/** Seed from the owner's brief: conversational, no em dashes, "Record Breaker" never "Record Holder". */
export const ownerVoiceProfile: VoiceProfileInput = {
  rules: ownerVoiceSeed,
  tone: ['Conversational, like talking to a friend. Plain words, no corporate tone.'],
  examples: [],
};
