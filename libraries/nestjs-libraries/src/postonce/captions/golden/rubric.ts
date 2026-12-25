import { z } from 'zod';
import type { PlatformProfile } from '../../profiles/profile.schema';
import type { BriefSource } from '../brief';
import type { GeneratedVariant } from '../generate';
import { LlmClient, parseJsonReply } from '../llm/llm';
import { judgePrompt } from '../prompts';

/** Three judge criteria, 1 to 5 each. */
const JUDGE_MAX = 15;

export interface JudgeScores {
  native: number;
  hook: number;
  voice: number;
  note: string;
}

/** Stored in GoldenScore.scores. Code criteria are 0 or 1; judge criteria 1 to 5. */
export interface RubricScores {
  /** could be scheduled (ready or needs only the owner's yes) */
  valid: number;
  /** fidelity check ran and found nothing added (AR-8.3) */
  faithful: number;
  /** no voice rule broken (AR-8.6) */
  voice: number;
  /** passed without a repair */
  firstTry: number;
  /** no DEFAULT-rule warnings such as the ideal length or the fold */
  withinIdeal: number;
  /** 2 to 3 explanation lines with real rule IDs */
  explained: number;
  native?: number;
  hook?: number;
  voiceJudge?: number;
  judgeNote?: string;
  status: GeneratedVariant['status'];
  attempts: number;
  total: number;
  max: number;
}

/** Pass 'unreadable' when the judge was asked but its reply could not be read: it scores 0 out of the same max. */
export function scoreVariant(g: GeneratedVariant, judge?: JudgeScores | 'unreadable'): RubricScores {
  const has = (pred: (ruleId: string) => boolean) => g.issues.some((i) => pred(i.ruleId));
  const code = {
    valid: g.status === 'needs_attention' ? 0 : 1,
    faithful: g.fidelity?.ok ? 1 : 0,
    voice: has((id) => id === 'AR-8.6') ? 0 : 1,
    firstTry: g.attempts === 1 ? 1 : 0,
    withinIdeal: g.issues.some((i) => i.severity === 'warn') ? 0 : 1,
    explained: has((id) => id === 'ENGINE-EXPLAIN' || id === 'ENGINE-FORMAT') ? 0 : 1,
  };
  const codeTotal = Object.values(code).reduce((a, b) => a + b, 0);
  const j = judge === 'unreadable' ? { native: 0, hook: 0, voice: 0, note: 'judge reply unreadable' } : judge;
  return {
    ...code,
    ...(j ? { native: j.native, hook: j.hook, voiceJudge: j.voice, judgeNote: j.note } : {}),
    status: g.status,
    attempts: g.attempts,
    total: codeTotal + (j ? j.native + j.hook + j.voice : 0),
    max: Object.keys(code).length + (j ? JUDGE_MAX : 0),
  };
}

const JudgeReply = z.object({
  native: z.number().int().min(1).max(5),
  hook: z.number().int().min(1).max(5),
  voice: z.number().int().min(1).max(5),
  note: z.string().default(''),
});

/** The model's 1 to 5 grades against the playbook; undefined when the reply cannot be read. */
export async function judgeVariant(
  llm: LlmClient,
  profile: PlatformProfile,
  playbook: string,
  source: BriefSource,
  g: GeneratedVariant,
): Promise<JudgeScores | undefined> {
  const res = await llm.complete({ stage: 'judge', tag: g.platform, messages: judgePrompt(profile, playbook, source, g.variant), temperature: 0 });
  const parsed = JudgeReply.safeParse(parseJsonReply(res.text));
  // the backend builds without strictNullChecks, where zod infers every key as optional
  return parsed.success ? (parsed.data as JudgeScores) : undefined;
}
