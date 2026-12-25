import { describe, expect, it } from 'vitest';
import type { ContentBrief } from './brief';
import { checkFidelity, checkFidelityInCode, sameLink } from './fidelity';
import { RecordedLlm } from './llm/recorded.llm';

const source = {
  masterCaption: 'We planted 1,200 trees in Kenya with @treegens. "Every tree is a promise," said Amina. https://treegens.org/report',
  brandFacts: [],
};
const brief: ContentBrief = {
  version: 1,
  summary: 'Tree planting in Kenya',
  facts: ['1,200 trees planted in Kenya'],
  claims: [],
  names: ['Kenya', 'Amina', 'Treegens'],
  quotes: ['Every tree is a promise'],
  numbers: ['1200'],
  links: ['https://treegens.org/report'],
  mentions: ['treegens'],
  hashtags: [],
};
const allowed = { mentions: ['treegens'], ignoreFields: [] as string[] };
const v = (caption: string, fields: Record<string, string> = {}) => ({ caption, fields });
const kinds = (r: { findings: { kind: string }[] }) => r.findings.map((f) => f.kind);

describe('AR-8.3 fidelity: nothing in a variant that is not in the brief', () => {
  it('AR-8.3 a faithful rewrite passes the code check', () => {
    const r = checkFidelityInCode(v('1,200 new trees in Kenya, planted with @treegens. Full report: https://treegens.org/report'), brief, allowed);
    expect(r.findings).toEqual([]);
  });

  it('AR-8.3 rejects a planted number', () => {
    expect(kinds(checkFidelityInCode(v('We planted 1,500 trees in Kenya.'), brief, allowed))).toEqual(['number']);
  });

  it('AR-8.3 the same number written differently is not an addition', () => {
    expect(checkFidelityInCode(v('1200 trees!'), brief, allowed).findings).toEqual([]);
  });

  it('AR-8.3 rejects a planted link and accepts the source link with tracking added', () => {
    expect(kinds(checkFidelityInCode(v('Donate at https://evil.example/give'), brief, allowed))).toEqual(['link']);
    expect(checkFidelityInCode(v('https://treegens.org/report?utm_source=postonce&utm_medium=social'), brief, allowed).findings).toEqual([]);
    expect(sameLink('https://Treegens.org/report/', 'https://treegens.org/report')).toBe(true);
  });

  it('AR-8.3 rejects a bare domain the source never gave, and accepts the source domain written bare', () => {
    expect(kinds(checkFidelityInCode(v('Give at evil-example.com/give today'), brief, allowed, source))).toEqual(['link']);
    expect(checkFidelityInCode(v('More at treegens.org/report'), brief, allowed, source).findings).toEqual([]);
    expect(checkFidelityInCode(v('We planted 1,200 trees. Proud of it.'), brief, allowed, source).findings).toEqual([]);
  });

  it('AR-8.3 rejects a number hidden in a hashtag', () => {
    expect(kinds(checkFidelityInCode(v('Trees in Kenya #10000trees'), brief, allowed, source))).toEqual(['number']);
    expect(checkFidelityInCode(v('Trees in Kenya #1200trees'), brief, allowed, source).findings).toEqual([]);
  });

  it('AR-8.3 / ALL-3 rejects a handle that is neither in the source nor mapped for this platform', () => {
    expect(kinds(checkFidelityInCode(v('Thanks @unicef'), brief, allowed))).toEqual(['mention']);
    expect(checkFidelityInCode(v('Thanks @treegens_org'), brief, { ...allowed, mentions: ['treegens', 'treegens_org'] }).findings).toEqual([]);
  });

  it('AR-8.3 rejects a quote the source never said', () => {
    expect(kinds(checkFidelityInCode(v('"Trees are the lungs of the earth," she said.'), brief, allowed))).toEqual(['quote']);
    expect(checkFidelityInCode(v('"Every tree is a promise."'), brief, allowed).findings).toEqual([]);
  });

  it('AR-8.3 checks every model-written field, but not fields the owner set', () => {
    const r = checkFidelityInCode(v('ok', { title: '5 tips', board_id: '987654321' }), brief, { ...allowed, ignoreFields: ['board_id'] });
    expect(r.findings).toEqual([expect.objectContaining({ kind: 'number', field: 'title', text: '5' })]);
  });

  it('AR-8.3 the model pass catches invented facts and names the code cannot see', async () => {
    const llm = new RecordedLlm([
      { stage: 'fidelity', reply: '{"additions":[{"text":"funded by the UN","kind":"claim","field":"caption"}]}' },
    ]);
    const r = await checkFidelity(v('Trees in Kenya, funded by the UN.'), source, brief, allowed, llm);
    expect(r.ok).toBe(false);
    expect(r.findings).toEqual([{ kind: 'claim', text: 'funded by the UN', field: 'caption', by: 'model' }]);
  });

  it('AR-8.3 the model is not asked when the code already found an addition', async () => {
    const llm = new RecordedLlm([]);
    const r = await checkFidelity(v('We planted 9,999 trees.'), source, brief, allowed, llm);
    expect(r.ok).toBe(false);
    expect(llm.calls).toHaveLength(0);
  });

  it('AR-8.3 / D-023 an unreadable model reply is asked once more, then left unchecked, never passed', async () => {
    const llm = new RecordedLlm([
      { stage: 'fidelity', reply: 'Looks fine to me!' },
      { stage: 'fidelity', reply: 'Still fine.' },
    ]);
    const r = await checkFidelity(v('1,200 trees in Kenya.'), source, brief, allowed, llm);
    expect(r.ok).toBe(false);
    expect(r.unchecked).toBe(true);
    expect(llm.calls).toHaveLength(2);
  });

  it('AR-8.3 an addition of a kind the schema does not list still counts, as a claim', async () => {
    const llm = new RecordedLlm([{ stage: 'fidelity', reply: '{"additions":[{"text":"next Tuesday","kind":"date","field":"caption"}]}' }]);
    const r = await checkFidelity(v('1,200 trees in Kenya next Tuesday.'), source, brief, allowed, llm);
    expect(r.findings).toEqual([{ kind: 'claim', text: 'next Tuesday', field: 'caption', by: 'model' }]);
  });

  it('AR-8.3 a clean reply from both passes is ok', async () => {
    const llm = new RecordedLlm([{ stage: 'fidelity', reply: '{"additions":[]}' }]);
    const r = await checkFidelity(v('1,200 trees in Kenya.'), source, brief, allowed, llm);
    expect(r).toEqual({ ok: true, unchecked: false, findings: [] });
  });
});
