import { z } from 'zod';
import { getProfile } from '../profiles';
import type { FormatId, PlatformProfile } from '../profiles/profile.schema';
import { rulePrefix, strategyFor } from '../profiles/strategy';
import { validateVariant } from '../validators/validate';
import type { Change, Intent, Issue, MediaInfo, ValidationContext, VariantInput } from '../validators/types';
import type { VoiceProfileInput } from '../voice/voice-profile';
import type { BriefSource, ContentBrief } from './brief';
import { checkFidelity, checkFidelityInCode, FidelityReport } from './fidelity';
import { LlmClient, LlmMessage, LlmSecretError, parseJsonReply } from './llm/llm';
import { playbookRuleIds } from './playbook';
import { generatePrompt, repairPrompt } from './prompts';

/** Repairs after the first generation; then the variant needs the owner's attention. */
export const MAX_REPAIRS = 3;

/** ready = can be scheduled; needs_confirmation = valid but the owner must say yes (e.g. a link price); needs_attention = could not be fixed. */
export type VariantStatus = 'ready' | 'needs_confirmation' | 'needs_attention';

export interface GenerateVariantInput {
  platform: string;
  format: FormatId;
  source: BriefSource;
  brief: ContentBrief;
  voice: VoiceProfileInput;
  /** text from loadPlaybook(platform) */
  playbook: string;
  intent: Intent;
  media: MediaInfo[];
  options: VariantInput['options'];
  /** fields the owner sets, e.g. a Pinterest board and link */
  ownerFields: Record<string, string>;
  /** handle map entries for this platform */
  handles: { label: string; handle: string }[];
  /** handles known to resolve here; null = map not loaded (ALL-3) */
  knownHandles: Set<string> | null;
  siblings: { platform: string; caption: string }[];
  recentHashes: Set<string>;
  overrides?: Record<string, boolean>;
}

export interface GeneratedVariant {
  platform: string;
  format: FormatId;
  status: VariantStatus;
  /** after automatic changes; never truncated */
  variant: VariantInput;
  issues: Issue[];
  changes: Change[];
  /** the model's 2 to 3 lines, then one line per automatic change (AR-0.2) */
  explanation: string[];
  fidelity?: FidelityReport;
  attempts: number;
  model: string;
}

/**
 * Which fields the model writes and which the owner sets, from profile and strategy data only:
 * a rule's `requireField` is the owner's; profile fields, `tagField` and `moveLinksToField` are the model's.
 * With `captionOnly` the model writes the caption and nothing else.
 */
export function fieldPlan(platform: string, captionOnly = false): { writable: string[]; owner: string[] } {
  const profile = mustProfile(platform);
  const rules = Object.values(strategyFor(platform));
  const owner = new Set(rules.map((r) => r.requireField).filter((f): f is string => typeof f === 'string'));
  const writable = new Set(
    [...Object.keys(profile.fields), ...rules.flatMap((r) => [r.tagField, r.moveLinksToField])].filter(
      (f): f is string => typeof f === 'string' && !owner.has(f),
    ),
  );
  return { writable: captionOnly ? [] : [...writable], owner: [...owner] };
}

function mustProfile(platform: string): PlatformProfile {
  const p = getProfile(platform);
  if (!p) throw new Error(`No profile for ${platform}.`);
  return p;
}

const Reply = z.object({
  caption: z.string(),
  fields: z.record(z.string()).default({}),
  explanation: z.array(z.string()),
});

const FORMAT_ISSUE: Issue = { ruleId: 'ENGINE-FORMAT', severity: 'block', message: 'Reply with the JSON object only: {"caption", "fields", "explanation"}.' };

const RULE_ID = /\b[A-Z]{1,4}-[A-Za-z0-9.]+(?:-[A-Za-z0-9]+)?/g;

function explanationIssues(lines: string[], known: Set<string>): Issue[] {
  const out: Issue[] = [];
  if (lines.length < 2 || lines.length > 3)
    out.push({ ruleId: 'ENGINE-EXPLAIN', severity: 'block', field: 'explanation', message: `Give 2 or 3 explanation lines, not ${lines.length}.` });
  const prefixes = new Set([...known].map((id) => id.split('-')[0]));
  for (const line of lines) {
    // "UTF-8" and the like look like IDs; only tokens with a playbook prefix are rule citations.
    const ids = (line.match(RULE_ID) ?? []).filter((id) => prefixes.has(id.split('-')[0]));
    if (!ids.length) out.push({ ruleId: 'ENGINE-EXPLAIN', severity: 'block', field: 'explanation', message: `Line "${line}" cites no playbook rule ID.` });
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length)
      out.push({ ruleId: 'ENGINE-EXPLAIN', severity: 'block', field: 'explanation', message: `Rule ${unknown.join(', ')} is not in the playbook; cite only real rule IDs.` });
  }
  return out;
}

/**
 * NEXT step 3: generate one platform's variant, validate it in code, check fidelity, and repair
 * up to MAX_REPAIRS times. Text is never cut; anything the model cannot fix ends as needs_attention.
 */
export async function generateVariant(i: GenerateVariantInput, llm: LlmClient): Promise<GeneratedVariant> {
  const profile = mustProfile(i.platform);
  const plan = fieldPlan(i.platform, i.options?.captionOnly);
  const prefix = rulePrefix(i.platform);
  const knownIds = new Set([...playbookRuleIds(i.playbook), ...Object.keys(strategyFor(i.platform)), `${prefix}-1`, `${prefix}-F-${i.format}`]);
  const ctx: ValidationContext = {
    profile,
    rulePrefix: prefix,
    strategy: strategyFor(i.platform),
    voice: i.voice.rules,
    overrides: i.overrides,
    siblings: i.siblings,
    recentHashes: i.recentHashes,
    knownHandles: i.knownHandles,
  };
  const usableHandles = i.handles.filter((h) => sourceMentions(i, h.label));
  const allowedHandles = [...i.brief.mentions, ...usableHandles.map((h) => h.handle)];
  const base: LlmMessage[] = generatePrompt({
    profile,
    format: i.format,
    playbook: i.playbook,
    voice: i.voice,
    source: i.source,
    brief: i.brief,
    intent: i.intent,
    writableFields: plan.writable,
    ownerFields: i.ownerFields,
    handles: usableHandles,
    siblings: i.siblings,
  });

  let messages = base;
  let stage: 'generate' | 'repair' = 'generate';
  let last: GeneratedVariant | undefined;

  for (let attempt = 1; attempt <= 1 + MAX_REPAIRS; attempt++) {
    const res = await llm.complete({ stage, tag: i.platform, messages });
    const parsed = Reply.safeParse(parseJsonReply(res.text));
    if (!parsed.success && last) {
      // Keep the last real draft for the owner; ask again for the JSON shape.
      last = { ...last, attempts: attempt };
      messages = repairPrompt(base, res.text, [FORMAT_ISSUE, ...last.issues.filter((x) => x.severity === 'block')]);
      stage = 'repair';
      continue;
    }
    const draft = parsed.success ? parsed.data : { caption: '', fields: {}, explanation: [] };
    const structural: Issue[] = parsed.success
      ? explanationIssues(draft.explanation, knownIds)
      : [FORMAT_ISSUE];

    const modelFields: Record<string, string> = {};
    for (const [k, val] of Object.entries(draft.fields)) {
      if (plan.writable.includes(k)) modelFields[k] = val;
      else structural.push({ ruleId: 'ENGINE-FIELD', severity: 'block', field: k, message: `${profile.displayName} has no field "${k}"; use only ${plan.writable.join(', ') || 'the caption'}.` });
    }

    const report = validateVariant(
      {
        platform: i.platform,
        format: i.format,
        caption: draft.caption,
        fields: { ...modelFields, ...i.ownerFields },
        media: i.media,
        intent: i.intent,
        options: i.options,
      },
      ctx,
    );
    let issues = [...structural, ...report.issues];
    const repairable = (x: Issue) => x.field === 'caption' || x.field === 'explanation' || plan.writable.includes(x.field ?? '') || x.ruleId.startsWith('ENGINE-');
    const blocks = () => issues.filter((x) => x.severity === 'block');

    let fidelity: FidelityReport | undefined;
    if (parsed.success && blocks().every(repairable)) {
      // The model pass costs a call, so it runs only once the code checks are clean.
      const allowed = { mentions: allowedHandles, ignoreFields: plan.owner };
      fidelity = blocks().length
        ? checkFidelityInCode(report.variant, i.brief, allowed, i.source)
        : await checkFidelity(report.variant, i.source, i.brief, allowed, llm, i.platform);
      if (fidelity.unchecked)
        issues.push({ ruleId: 'AR-8.3', severity: 'block', message: 'The fidelity check could not be read, so this version is not trusted. Regenerate it.' });
      for (const f of fidelity.findings)
        issues.push({ ruleId: 'AR-8.3', severity: 'block', field: plan.writable.includes(f.field) ? f.field : 'caption', message: `"${f.text}" is not in the master post (${f.kind}). Remove it.` });
    }
    issues = dedupe(issues);

    const status: VariantStatus = blocks().length
      ? 'needs_attention'
      : issues.some((x) => x.severity === 'confirm')
        ? 'needs_confirmation'
        : 'ready';
    last = {
      platform: i.platform,
      format: i.format,
      status,
      variant: report.variant,
      issues,
      changes: report.changes,
      explanation: [...draft.explanation, ...report.changes.map((c) => `${c.ruleId}: ${c.description}`)],
      fidelity,
      attempts: attempt,
      model: res.model,
    };

    const fixable = blocks().length > 0 && blocks().every(repairable) && !fidelity?.unchecked;
    if (!fixable) return last;
    messages = repairPrompt(base, res.text, blocks());
    stage = 'repair';
  }
  return last!;
}

/** A handle-map label counts only when the source names it as a whole word ("Tim", not "time"). */
function sourceMentions(i: GenerateVariantInput, label: string): boolean {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = new RegExp(`(^|[^\\p{L}\\p{N}_])${esc}($|[^\\p{L}\\p{N}_])`, 'iu');
  return word.test(i.source.masterCaption) || i.brief.names.some((n) => n.toLowerCase() === label.toLowerCase());
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((x) => {
    const k = `${x.ruleId}|${x.field}|${x.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * One generation per platform, in order; each sees the captions already written so none mirrors another (ALL-1).
 * `written` are captions of the same post that are kept as they are (locked or not regenerated); they count as written first.
 */
export async function generatePost(
  inputs: Omit<GenerateVariantInput, 'siblings'>[],
  llm: LlmClient,
  written: { platform: string; caption: string }[] = [],
): Promise<GeneratedVariant[]> {
  const out: GeneratedVariant[] = [];
  for (const i of inputs) {
    const siblings = [...written.filter((w) => w.caption), ...out.filter((g) => g.variant.caption).map((g) => ({ platform: g.platform, caption: g.variant.caption }))];
    try {
      out.push(await generateVariant({ ...i, siblings }, llm));
    } catch (e) {
      // A leaked secret stops the whole post; any other failure stays on its platform (AR-2.12).
      if (e instanceof LlmSecretError) throw e;
      out.push(failedVariant(i, e));
    }
  }
  return out;
}

function failedVariant(i: Omit<GenerateVariantInput, 'siblings'>, e: unknown): GeneratedVariant {
  const reason = e instanceof Error ? e.message : String(e);
  return {
    platform: i.platform,
    format: i.format,
    status: 'needs_attention',
    variant: { platform: i.platform, format: i.format, caption: '', fields: { ...i.ownerFields }, media: i.media, intent: i.intent, options: i.options },
    issues: [{ ruleId: 'ENGINE-LLM', severity: 'block', message: `The ${i.platform} version could not be written: ${reason} Regenerate it.` }],
    changes: [],
    explanation: [],
    attempts: 0,
    model: '',
  };
}
