import { describe, expect, it, vi } from 'vitest';
import { getProfile } from '../../profiles';
import { rulePrefix, strategyFor } from '../../profiles/strategy';
import { validateVariant } from '../../validators/validate';
import { ownerVoiceProfile } from '../../voice/voice-profile';
import { MemoryBriefCache } from '../brief';
import type { GeneratedVariant } from '../generate';
import { RecordedLlm } from '../llm/recorded.llm';
import recording from '../recordings/golden-case-01.json';
import { GOLDEN_CASES, GOLDEN_TARGETS, TIER_1 } from './golden-set';
import { GoldenScoreRepository } from './golden-score.repository';
import { runGoldenSet } from './run';
import { scoreVariant } from './rubric';

describe('Golden set (NEXT step 5): 10 master posts × Tier 1 platforms', () => {
  it('NEXT-5 has 10 distinct master posts and a target for every Tier 1 platform', () => {
    expect(GOLDEN_CASES).toHaveLength(10);
    expect(new Set(GOLDEN_CASES.map((c) => c.id)).size).toBe(10);
    expect(Object.keys(GOLDEN_TARGETS).sort()).toEqual([...TIER_1].sort());
    for (const p of TIER_1) expect(getProfile(p), p).toBeDefined();
  });

  it('NEXT-5 every target format exists and its sample media passes the profile limits, so scores measure captions only', () => {
    for (const p of TIER_1) {
      const t = GOLDEN_TARGETS[p];
      const r = validateVariant(
        { platform: p, format: t.format, caption: 'ok', fields: { ...t.ownerFields }, media: t.media, options: t.options, intent: 'value_first' },
        { profile: getProfile(p)!, rulePrefix: rulePrefix(p), strategy: strategyFor(p), voice: ownerVoiceProfile.rules, siblings: [], recentHashes: new Set(), knownHandles: new Set() },
      );
      const mediaBlocks = r.issues.filter((i) => i.severity === 'block' && (i.field?.startsWith('media') || i.ruleId.includes('-F-')));
      expect(mediaBlocks, p).toEqual([]);
    }
  });

  it('AR-8.6 the golden set tests the voice rules: one master uses "Record Breaker", one carries an em dash', () => {
    expect(GOLDEN_CASES.some((c) => c.masterCaption.includes('Record Breaker'))).toBe(true);
    expect(GOLDEN_CASES.some((c) => c.masterCaption.includes('—'))).toBe(true);
  });
});

const g = (over: Partial<GeneratedVariant> = {}): GeneratedVariant => ({
  platform: 'x',
  format: 'text',
  status: 'ready',
  variant: { platform: 'x', format: 'text', caption: 'c', fields: {}, media: [], options: {} },
  issues: [],
  changes: [],
  explanation: ['X-2: a.', 'X-4: b.'],
  fidelity: { ok: true, unchecked: false, findings: [] },
  attempts: 1,
  model: 'm',
  ...over,
});

describe('Rubric', () => {
  it('NEXT-5 a clean first-try variant scores full marks on the code criteria', () => {
    const s = scoreVariant(g());
    expect(s).toMatchObject({ valid: 1, faithful: 1, voice: 1, firstTry: 1, withinIdeal: 1, explained: 1, total: 6, max: 6 });
  });

  it('NEXT-5 / AR-8.3 an unfaithful, repaired, over-ideal variant loses those points', () => {
    const s = scoreVariant(
      g({
        status: 'needs_attention',
        attempts: 4,
        fidelity: { ok: false, unchecked: false, findings: [{ kind: 'number', text: '9', field: 'caption', by: 'code' }] },
        issues: [
          { ruleId: 'X-2', severity: 'warn', message: 'long' },
          { ruleId: 'AR-8.6', severity: 'block', message: 'em dash' },
        ],
      }),
    );
    expect(s).toMatchObject({ valid: 0, faithful: 0, voice: 0, firstTry: 0, withinIdeal: 0, total: 1 });
  });

  it('NEXT-5 an unreadable judge reply scores 0 out of the same max, so runs stay comparable', () => {
    expect(scoreVariant(g(), 'unreadable')).toMatchObject({ total: 6, max: 21, native: 0 });
  });

  it('NEXT-5 judge scores add to the total, out of 15 more', () => {
    const s = scoreVariant(g(), { native: 4, hook: 3, voice: 5, note: 'ok' });
    expect(s.total).toBe(18);
    expect(s.max).toBe(21);
  });
});

describe('Golden run', () => {
  it('NEXT-5 runs a case through the real pipeline on each platform with one brief and returns GoldenScore rows (replies are hand-written, so this tests wiring, not quality)', async () => {
    const llm = new RecordedLlm(recording.recordings as never, 'anthropic/claude-opus-5.5');
    const out = await runGoldenSet({
      llm,
      runId: 'run-test',
      cases: GOLDEN_CASES.slice(0, 1),
      platforms: ['x', 'threads'],
      voice: ownerVoiceProfile,
      cache: new MemoryBriefCache(),
      judge: true,
    });
    expect(llm.unused).toEqual([]);
    expect(llm.calls.filter((c) => c.stage === 'brief')).toHaveLength(1);
    expect(out.rows.map((r) => [r.caseId, r.platform])).toEqual([
      ['g01', 'x'],
      ['g01', 'threads'],
    ]);
    expect(out.rows[0]).toMatchObject({ runId: 'run-test', model: 'anthropic/claude-opus-5.5' });
    expect(out.rows[0].scores).toMatchObject({ valid: 1, faithful: 1, native: 4 });
  });

  it('NEXT-5 a platform whose owner fields the case cannot fill is skipped with a reason, not scored as a failure', async () => {
    const noLink = GOLDEN_CASES.find((c) => !c.link)!;
    const out = await runGoldenSet({
      llm: new RecordedLlm([]),
      runId: 'r',
      cases: [noLink],
      platforms: ['pinterest'],
      voice: ownerVoiceProfile,
      cache: new MemoryBriefCache(),
      judge: false,
    });
    expect(out.rows).toEqual([]);
    expect(out.skipped).toEqual([{ caseId: noLink.id, platform: 'pinterest', reason: 'needs owner field link' }]);
  });

  it('AR-0.1 scores are saved and read scoped to the organization', async () => {
    const createMany = vi.fn(async () => ({ count: 1 }));
    const findMany = vi.fn(async () => []);
    const repo = new GoldenScoreRepository({ model: { goldenScore: { createMany, findMany } } } as never);
    await repo.getRun('org-2', 'r');
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'org-2', runId: 'r' } }));
    await repo.saveRun('org-1', [{ runId: 'r', caseId: 'g01', platform: 'x', model: 'm', scores: scoreVariant(g()) }]);
    expect(createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ organizationId: 'org-1', runId: 'r', caseId: 'g01', platform: 'x', model: 'm' })],
      skipDuplicates: true,
    });
  });
});
