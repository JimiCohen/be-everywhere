import { getProfile } from '../../profiles';
import type { VoiceProfileInput } from '../../voice/voice-profile';
import { BriefCache, BriefSource, getBrief } from '../brief';
import { fieldPlan, generateVariant, GeneratedVariant } from '../generate';
import type { LlmClient } from '../llm/llm';
import { loadPlaybook } from '../playbook';
import type { GoldenCase } from './golden-set';
import { GOLDEN_TARGETS, TIER_1 } from './golden-set';
import { judgeVariant, RubricScores, scoreVariant } from './rubric';

/** One GoldenScore row, before it is stored with its organization. */
export interface GoldenScoreRow {
  runId: string;
  caseId: string;
  platform: string;
  model: string;
  scores: RubricScores;
}

export interface GoldenRunInput {
  llm: LlmClient;
  runId: string;
  cases: GoldenCase[];
  platforms: readonly (typeof TIER_1)[number][];
  voice: VoiceProfileInput;
  cache: BriefCache;
  /** also ask the model to grade nativeness, hook and voice */
  judge: boolean;
  playbooksDir?: string;
}

/**
 * Runs each golden case through the real pipeline (brief, generate, validate, repair, fidelity)
 * on each platform and scores the result. Platforms see the captions written before them (ALL-1).
 * Nothing is published. Returns rows for GoldenScoreRepository.saveRun.
 */
export async function runGoldenSet(input: GoldenRunInput) {
  const rows: GoldenScoreRow[] = [];
  const variants: GeneratedVariant[] = [];
  const skipped: { caseId: string; platform: string; reason: string }[] = [];
  const playbooks = Object.fromEntries(input.platforms.map((p) => [p, loadPlaybook(p, input.playbooksDir)]));

  for (const c of input.cases) {
    const runnable: { platform: (typeof TIER_1)[number]; ownerFields: Record<string, string> }[] = [];
    for (const p of input.platforms) {
      const t = GOLDEN_TARGETS[p];
      const ownerFields = Object.fromEntries(Object.entries(t.ownerFields).map(([k, v]) => [k, v === '{link}' ? c.link ?? '' : v]));
      const missing = fieldPlan(p).owner.find((f) => !ownerFields[f]);
      if (missing) skipped.push({ caseId: c.id, platform: p, reason: `needs owner field ${missing}` });
      else runnable.push({ platform: p, ownerFields });
    }
    if (!runnable.length) continue;

    const source: BriefSource = { masterCaption: c.masterCaption, link: c.link, brandFacts: c.brandFacts };
    const { brief } = await getBrief(source, input.llm, input.cache);
    const siblings: { platform: string; caption: string }[] = [];

    for (const { platform, ownerFields } of runnable) {
      const t = GOLDEN_TARGETS[platform];
      const gen = await generateVariant(
        {
          platform,
          format: t.format,
          source,
          brief,
          voice: input.voice,
          playbook: playbooks[platform],
          intent: c.intent,
          media: t.media,
          options: t.options,
          ownerFields,
          handles: [],
          knownHandles: new Set(brief.mentions),
          siblings: [...siblings],
          recentHashes: new Set(),
        },
        input.llm,
      );
      siblings.push({ platform, caption: gen.variant.caption });
      variants.push(gen);
      const judge = input.judge ? ((await judgeVariant(input.llm, getProfile(platform)!, playbooks[platform], source, gen)) ?? 'unreadable') : undefined;
      rows.push({ runId: input.runId, caseId: c.id, platform, model: gen.model, scores: scoreVariant(gen, judge) });
    }
  }
  return { rows, variants, skipped };
}
