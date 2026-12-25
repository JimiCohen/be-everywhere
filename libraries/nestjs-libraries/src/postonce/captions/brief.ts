import { createHash } from 'crypto';
import { z } from 'zod';
import { findHashtags, findMentions, findUrls } from '../validators/normalize';
import { LlmClient, parseJsonReply } from './llm/llm';
import { briefPrompt } from './prompts';

/** Bump when the brief's shape or prompt changes, so cached briefs are rebuilt. */
export const BRIEF_VERSION = 1;

/** What the master post says. Variants may use only this (AR-8.3). */
export interface ContentBrief {
  version: number;
  summary: string;
  facts: string[];
  claims: string[];
  names: string[];
  quotes: string[];
  /** read by code: normalized numbers, links, handles and hashtags of the source */
  numbers: string[];
  links: string[];
  mentions: string[];
  hashtags: string[];
}

/** The source a brief is built from: master caption, its link and the workspace's saved brand facts. */
export interface BriefSource {
  masterCaption: string;
  link?: string;
  brandFacts: string[];
}

/** Where briefs are kept between calls. The app stores them on ComposedPost.brief / briefHash. */
export interface BriefCache {
  get(hash: string): Promise<ContentBrief | undefined>;
  set(hash: string, brief: ContentBrief): Promise<void>;
}

export class MemoryBriefCache implements BriefCache {
  private readonly map = new Map<string, ContentBrief>();
  async get(hash: string) {
    return this.map.get(hash);
  }
  async set(hash: string, brief: ContentBrief) {
    this.map.set(hash, brief);
  }
}

export const sourceText = (src: BriefSource) => [src.masterCaption, src.link ?? '', ...src.brandFacts].join('\n');

export function briefHash(src: BriefSource): string {
  const key = JSON.stringify({ v: BRIEF_VERSION, caption: src.masterCaption, link: src.link ?? null, facts: [...src.brandFacts].sort() });
  return createHash('sha256').update(key).digest('hex');
}

/** "1,200" -> "1200", "3.50" -> "3.5", "1.200.000" -> "1200000". */
export function normalizeNumber(raw: string): string {
  if (/^\d{1,3}([.,])\d{3}(\1\d{3})+$/.test(raw) || /^\d{1,3}(,\d{3})+$/.test(raw)) return raw.replace(/[.,]/g, '');
  const n = raw.replace(',', '.');
  return n.includes('.') ? n.replace(/0+$/, '').replace(/\.$/, '') : n;
}

/** Numbers in prose; digits inside links, hashtags and handles do not count. */
export function extractNumbers(text: string): string[] {
  let masked = text;
  for (const u of findUrls(text)) masked = masked.split(u).join(' ');
  masked = masked.replace(/[#@][\p{L}\p{N}_.]+/gu, ' ');
  return Array.from(masked.matchAll(/\d+(?:[.,]\d+)*/g), (m) => normalizeNumber(m[0]));
}

const squash = (s: string) => s.toLowerCase().replace(/[“”"‘’']/g, '').replace(/\s+/g, ' ').trim();

/** Word stems of four letters or more; "planted" and "planting" share "plant". */
const stems = (s: string) =>
  (s.toLowerCase().match(/\p{L}{4,}/gu) ?? []).map((w) => w.slice(0, 5));

/**
 * A model-written brief line traces to the source when all its numbers are in the source and
 * most of its words are (AR-8.3). Paraphrase passes; an added fact like "funded by the UN" does not.
 */
export function tracesToSource(line: string, sourceNumbers: Set<string>, sourceStems: Set<string>): boolean {
  if (extractNumbers(line).some((n) => !sourceNumbers.has(n))) return false;
  const words = stems(line);
  if (!words.length) return true;
  return words.filter((w) => sourceStems.has(w)).length / words.length >= TRACE_SHARE;
}
/** Share of a brief line's words that must appear in the source. */
const TRACE_SHARE = 0.75;

const BriefReply = z.object({
  summary: z.string(),
  facts: z.array(z.string()),
  claims: z.array(z.string()),
  names: z.array(z.string()),
  quotes: z.array(z.string()),
});

/**
 * Returns the brief for a source, building it once per hash (NEXT step 2).
 * Numbers, links, handles and hashtags come from code. Names and quotes the model lists but
 * the source does not contain are dropped and reported in `dropped`.
 */
export async function getBrief(
  src: BriefSource,
  llm: LlmClient,
  cache: BriefCache,
): Promise<{ brief: ContentBrief; hash: string; cached: boolean; dropped: string[] }> {
  const hash = briefHash(src);
  const hit = await cache.get(hash);
  if (hit && hit.version === BRIEF_VERSION) return { brief: hit, hash, cached: true, dropped: [] };

  const res = await llm.complete({ stage: 'brief', messages: briefPrompt(src), temperature: 0 });
  const parsed = BriefReply.safeParse(parseJsonReply(res.text));
  if (!parsed.success) throw new Error('The content brief reply was not the expected JSON; nothing was cached.');

  const text = sourceText(src);
  const lower = text.toLowerCase();
  const plain = squash(text);
  const dropped: string[] = [];
  const keep = (kind: string, list: string[], test: (s: string) => boolean) =>
    list.filter((s) => {
      const ok = s.trim() !== '' && test(s);
      if (!ok) dropped.push(`${kind}: ${s}`);
      return ok;
    });

  const numbers = new Set(extractNumbers(text));
  const sourceStems = new Set(stems(text));
  const traces = (s: string) => tracesToSource(s, numbers, sourceStems);
  const summary = traces(parsed.data.summary) ? parsed.data.summary : '';
  if (!summary && parsed.data.summary) dropped.push(`summary: ${parsed.data.summary}`);

  const brief: ContentBrief = {
    version: BRIEF_VERSION,
    summary,
    facts: keep('fact', parsed.data.facts, traces),
    claims: keep('claim', parsed.data.claims, traces),
    names: keep('name', parsed.data.names, (n) => lower.includes(n.toLowerCase())),
    quotes: keep('quote', parsed.data.quotes, (q) => plain.includes(squash(q))),
    numbers: [...numbers],
    links: [...new Set(findUrls(text))],
    mentions: [...new Set(findMentions(src.masterCaption))],
    hashtags: [...new Set(findHashtags(src.masterCaption))],
  };
  await cache.set(hash, brief);
  return { brief, hash, cached: false, dropped };
}
