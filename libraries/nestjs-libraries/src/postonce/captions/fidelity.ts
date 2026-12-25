import { z } from 'zod';
import { findHashtags, findMentions, findUrls } from '../validators/normalize';
import type { VariantInput } from '../validators/types';
import { BriefSource, ContentBrief, extractNumbers, normalizeNumber, sourceText } from './brief';
import { LlmClient, parseJsonReply } from './llm/llm';
import { fidelityPrompt } from './prompts';

const KINDS = ['fact', 'number', 'claim', 'quote', 'name', 'link', 'mention'] as const;
export type FindingKind = (typeof KINDS)[number];

export interface FidelityFinding {
  kind: FindingKind;
  text: string;
  field: string;
  by: 'code' | 'model';
}

export interface FidelityReport {
  ok: boolean;
  /** the model pass could not be read: fidelity is unknown, so not ok (D-023) */
  unchecked: boolean;
  findings: FidelityFinding[];
}

export interface FidelityAllowed {
  /** handles the variant may use: the source's own plus handle-map entries for names in the source */
  mentions: string[];
  /** fields the owner set (a board, a link), not written by the model */
  ignoreFields: string[];
}

type Texts = Pick<VariantInput, 'caption' | 'fields'>;

/** Links match when only the case of the host, a trailing slash or utm_* tracking differs. */
export function sameLink(a: string, b: string): boolean {
  const norm = (s: string) => {
    try {
      const u = new URL(s);
      for (const k of [...u.searchParams.keys()]) if (k.startsWith('utm_')) u.searchParams.delete(k);
      return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/$/, '')}${u.search}${u.hash}`;
    } catch {
      return s;
    }
  };
  return norm(a) === norm(b);
}

/** Domains written without https://, e.g. "treegens.org/give". Text inside full links is skipped. */
const bareDomains = (text: string) => {
  let masked = text;
  for (const u of findUrls(text)) masked = masked.split(u).join(' ');
  masked = masked.replace(/\S*@\S+/g, ' ');
  return Array.from(masked.matchAll(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/gi), (m) => m[0].replace(/[.,;:!?)]+$/, '')).filter(
    (d) => /[a-z]/i.test(d.split('.').pop() ?? ''),
  );
};

const squash = (s: string) =>
  s.toLowerCase().replace(/[“”"‘’']/g, '').replace(/\s+/g, ' ').trim().replace(/[.,!?;:]+$/, '');
/** Quoted spans of three words or more; shorter ones are emphasis, not quotes. */
const quotesIn = (text: string) =>
  Array.from(text.matchAll(/["“]([^"”]+)["”]/g), (m) => m[1]).filter((q) => q.trim().split(/\s+/).length >= 3);

const entries = (v: Texts, ignore: string[]): [string, string][] => [
  ['caption', v.caption],
  ...Object.entries(v.fields).filter(([k]) => !ignore.includes(k)),
];

/** Deterministic pass: numbers, links, handles and quotes must all come from the source (AR-8.3). */
export function checkFidelityInCode(v: Texts, brief: ContentBrief, allowed: FidelityAllowed, src?: BriefSource): FidelityReport {
  const findings: FidelityFinding[] = [];
  const numbers = new Set(brief.numbers);
  const handles = new Set(allowed.mentions.map((h) => h.toLowerCase()));
  const sourceRaw = (src ? sourceText(src) : [...brief.links, ...brief.quotes].join('\n')).toLowerCase();
  const sourcePlain = squash(sourceRaw);
  const add = (kind: FindingKind, text: string, field: string) => findings.push({ kind, text, field, by: 'code' });

  for (const [field, text] of entries(v, allowed.ignoreFields)) {
    for (const n of extractNumbers(text)) if (!numbers.has(n)) add('number', n, field);
    for (const u of findUrls(text)) if (!brief.links.some((l) => sameLink(l, u))) add('link', u, field);
    for (const d of bareDomains(text)) {
      const host = d.toLowerCase().split('/')[0];
      if (!sourceRaw.includes(host) && !brief.links.some((l) => sameLink(l, `https://${d}`))) add('link', d, field);
    }
    for (const tag of findHashtags(text))
      for (const n of tag.match(/\d+/g) ?? []) if (!numbers.has(normalizeNumber(n))) add('number', `#${tag}`, field);
    for (const h of findMentions(text)) if (!handles.has(h.toLowerCase())) add('mention', '@' + h, field);
    for (const q of quotesIn(text)) {
      const inSource = sourcePlain.includes(squash(q)) || brief.quotes.some((bq) => squash(bq).includes(squash(q)));
      if (!inSource) add('quote', q, field);
    }
  }
  return { ok: findings.length === 0, unchecked: false, findings };
}

const ModelReply = z.object({
  additions: z.array(
    z.object({ text: z.string(), kind: z.string().default('claim'), field: z.string().default('caption') }),
  ),
});

/**
 * Code pass first; when it is clean, the model lists facts, claims and names the code cannot see.
 * An unreadable model reply means unchecked, which is not ok.
 */
export async function checkFidelity(
  v: Texts,
  src: BriefSource,
  brief: ContentBrief,
  allowed: FidelityAllowed,
  llm: LlmClient,
  tag?: string,
): Promise<FidelityReport> {
  const code = checkFidelityInCode(v, brief, allowed, src);
  if (!code.ok) return code;

  const shown = { caption: v.caption, fields: Object.fromEntries(entries(v, allowed.ignoreFields).slice(1)) };
  // One re-ask on an unreadable reply; after that fidelity is unknown, which is not ok.
  let parsed: ReturnType<typeof ModelReply.safeParse> | undefined;
  for (let i = 0; i < 2 && !parsed?.success; i++) {
    const res = await llm.complete({ stage: 'fidelity', tag, messages: fidelityPrompt(src, brief, shown), temperature: 0 });
    parsed = ModelReply.safeParse(parseJsonReply(res.text));
  }
  if (!parsed?.success) return { ok: false, unchecked: true, findings: [] };
  const findings = parsed.data.additions.map(
    (a): FidelityFinding => ({ kind: (KINDS as readonly string[]).includes(a.kind) ? (a.kind as FindingKind) : 'claim', text: a.text, field: a.field, by: 'model' }),
  );
  return { ok: findings.length === 0, unchecked: false, findings };
}
