import type { FormatId, PlatformProfile } from '../profiles/profile.schema';
import type { Intent, Issue, VariantInput } from '../validators/types';
import type { VoiceProfileInput } from '../voice/voice-profile';
import type { BriefSource, ContentBrief } from './brief';
import type { LlmMessage } from './llm/llm';

/**
 * Prompt text for every model stage. Inputs are post text, the brief, the playbook and the voice
 * profile only: never an Integration row, token or key (AR-8.5).
 */

const NEVER_INVENT =
  'Never invent content. Use only facts, numbers, claims, quotes, names, handles and links found in the SOURCE or the BRIEF. ' +
  'If something is not there, leave it out. Do not add statistics, examples, testimonials, dates, prices or calls to action that name things the source does not.';

const json = (v: unknown) => JSON.stringify(v, null, 2);

function sourceBlock(src: BriefSource): string {
  return [
    'SOURCE (master caption):',
    src.masterCaption,
    src.link ? `\nSOURCE link: ${src.link}` : '',
    src.brandFacts.length ? `\nSaved brand facts:\n${src.brandFacts.map((f) => `- ${f}`).join('\n')}` : '',
  ].join('\n');
}

export function briefPrompt(src: BriefSource): LlmMessage[] {
  return [
    {
      role: 'system',
      content:
        'You read a social media post and list what it says, so other platforms\' versions can be checked against it. ' +
        'Copy wording from the source; do not add anything. Reply with one JSON object and nothing else: ' +
        '{"summary": string, "facts": string[], "claims": string[], "names": string[], "quotes": string[]}. ' +
        'names: people, organisations, places, products and events exactly as written. quotes: exact quoted words only.',
    },
    { role: 'user', content: sourceBlock(src) },
  ];
}

/** One line per limit the profile sets, read from the profile (never a number written here). */
export function limitLines(profile: PlatformProfile, format: FormatId): string[] {
  const lines: string[] = [];
  const c = profile.caption;
  if (c.maxLength) lines.push(`caption: at most ${c.maxLength.value} (${c.counting.value})`);
  if (c.maxBytes) lines.push(`caption: at most ${c.maxBytes.value} UTF-8 bytes`);
  if (c.foldChars) lines.push(`caption: hook in the first ${c.foldChars.value} characters (the fold on phones)`);
  if (c.foldLines) lines.push(`caption: hook in the first ${c.foldLines.value} lines`);
  if (c.newlinesPreserved?.value === false) lines.push('caption: line breaks are not kept on this platform; write one paragraph');
  for (const [name, f] of Object.entries(profile.fields)) {
    if (f.maxLength) lines.push(`${name}: at most ${f.maxLength.value} (${f.counting.value})`);
    if (f.required?.value) lines.push(`${name}: required`);
  }
  if (profile.hashtags.max) lines.push(`hashtags: at most ${profile.hashtags.max.value}`);
  if (profile.mentions.max) lines.push(`mentions: at most ${profile.mentions.max.value}`);
  if (!profile.formats[format]) lines.push(`format ${format} is not offered on ${profile.displayName}`);
  return lines;
}

export interface GeneratePromptInput {
  profile: PlatformProfile;
  format: FormatId;
  playbook: string;
  voice: VoiceProfileInput;
  source: BriefSource;
  brief: ContentBrief;
  intent: Intent;
  /** fields the model writes besides the caption */
  writableFields: string[];
  /** fields the owner supplies; the model must not write them */
  ownerFields: Record<string, string>;
  /** handle map entries usable on this platform */
  handles: { label: string; handle: string }[];
  /** other platforms' captions of the same post: do not mirror them (ALL-1) */
  siblings: { platform: string; caption: string }[];
}

function voiceBlock(v: VoiceProfileInput): string {
  return [
    'VOICE (AR-8.1):',
    ...v.tone.map((t) => `- ${t}`),
    ...v.rules.bannedChars.map((c) => `- Never use the ${c.name} (${c.char}).`),
    ...v.rules.bannedPhrases.map((p) => (p.replacement ? `- Say "${p.replacement}", never "${p.phrase}".` : `- Never say "${p.phrase}".`)),
    ...(v.examples.length ? ['Style examples (for tone only, never as facts):', ...v.examples.map((e) => `> ${e}`)] : []),
  ].join('\n');
}

export function generatePrompt(i: GeneratePromptInput): LlmMessage[] {
  const fieldSpec = Object.fromEntries(i.writableFields.map((f) => [f, 'string']));
  return [
    {
      role: 'system',
      content: [
        `You write the native ${i.profile.displayName} version of one post, format "${i.format}". Write it fresh for this platform; never shorten another version.`,
        NEVER_INVENT,
        voiceBlock(i.voice),
        `PLAYBOOK for ${i.profile.displayName} (follow HARD and DEFAULT rules; cite rule IDs):\n${i.playbook}`,
        `LIMITS (from the platform profile):\n${limitLines(i.profile, i.format).map((l) => `- ${l}`).join('\n')}`,
        'Reply with one JSON object and nothing else: ' +
          json({ caption: 'string', fields: fieldSpec, explanation: ['2 or 3 short lines, each starting with the playbook rule IDs it follows, e.g. "X-2: ..."'] }),
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        sourceBlock(i.source),
        `BRIEF:\n${json(i.brief)}`,
        `Post intent: ${i.intent} (ALL-6).`,
        Object.keys(i.ownerFields).length ? `Set by the owner, do not write: ${Object.keys(i.ownerFields).join(', ')}.` : '',
        i.handles.length ? `Handles on ${i.profile.displayName}: ${i.handles.map((h) => `${h.label} = @${h.handle}`).join('; ')}. Use no other handles.` : 'Use no @handles that are not in the source.',
        i.siblings.length
          ? `Other platforms already got these; do not mirror their wording or hashtags (ALL-1):\n${i.siblings.map((s) => `[${s.platform}] ${s.caption}`).join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];
}

/** Asks for a corrected version, naming each problem. Repairs rewrite; they never cut text mid-word. */
export function repairPrompt(base: LlmMessage[], previousReply: string, issues: Issue[]): LlmMessage[] {
  return [
    ...base,
    { role: 'assistant', content: previousReply },
    {
      role: 'user',
      content:
        'That version has problems. Rewrite it so all of these are fixed, keep everything else that worked, and reply with the same JSON shape:\n' +
        issues.map((x) => `- [${x.ruleId}]${x.field ? ` ${x.field}:` : ''} ${x.message}`).join('\n'),
    },
  ];
}

export function fidelityPrompt(src: BriefSource, brief: ContentBrief, v: Pick<VariantInput, 'caption' | 'fields'>): LlmMessage[] {
  return [
    {
      role: 'system',
      content:
        'You check a rewritten social post against its source. List every fact, number, claim, quote, name or link in the VARIANT that the SOURCE and BRIEF do not support. ' +
        'Rewording, tone, hashtags made from words in the source, and calls to action that add no facts are fine. ' +
        'Reply with one JSON object and nothing else: {"additions": [{"text": string, "kind": "fact"|"number"|"claim"|"quote"|"name"|"link", "field": string}]}. An empty list means it is faithful.',
    },
    { role: 'user', content: [sourceBlock(src), `BRIEF (a reading of the SOURCE; where they differ, the SOURCE wins):\n${json(brief)}`, `VARIANT:\n${json({ caption: v.caption, fields: v.fields })}`].join('\n\n') },
  ];
}

export function judgePrompt(profile: PlatformProfile, playbook: string, src: BriefSource, v: Pick<VariantInput, 'caption' | 'fields'>): LlmMessage[] {
  return [
    {
      role: 'system',
      content:
        `You grade one ${profile.displayName} post written from a source post, against the playbook below. Score each from 1 (poor) to 5 (excellent): ` +
        'native (reads like it was written for this platform), hook (the opening earns the read before the fold), voice (conversational, plain words). ' +
        'Reply with one JSON object and nothing else: {"native": number, "hook": number, "voice": number, "note": string}.\n\n' +
        playbook,
    },
    { role: 'user', content: [sourceBlock(src), `VARIANT:\n${json({ caption: v.caption, fields: v.fields })}`].join('\n\n') },
  ];
}
