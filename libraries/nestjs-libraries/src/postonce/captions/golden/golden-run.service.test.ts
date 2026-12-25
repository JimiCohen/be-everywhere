import { describe, expect, it, vi } from 'vitest';
import { MemoryBriefCache } from '../brief';
import { RecordedLlm } from '../llm/recorded.llm';
import recording from '../recordings/golden-case-01.json';
import { ownerVoiceProfile } from '../../voice/voice-profile';
import { GoldenRunService } from './golden-run.service';

function setup(llm: RecordedLlm | null) {
  const saveRun = vi.fn(async () => ({ count: 2 }));
  const getRun = vi.fn(async (_org: string, runId: string) => [
    { runId, caseId: 'g01', platform: 'x', model: 'm', scores: { total: 6, max: 6 } },
    { runId, caseId: 'g01', platform: 'threads', model: 'm', scores: { total: 3, max: 6 } },
  ]);
  const s = new GoldenRunService(
    { saveRun, getRun } as never,
    { get: async () => ownerVoiceProfile } as never,
    { forOrganization: () => new MemoryBriefCache() } as never,
    { client: () => llm, available: () => !!llm } as never,
  );
  return { s, saveRun, getRun };
}

describe('Golden-set runner route (Phase 2b step 5)', () => {
  it('NEXT-5 runs the golden set through the real pipeline with the workspace voice and stores the scores for the organization', async () => {
    const llm = new RecordedLlm(recording.recordings as never, 'anthropic/claude-opus-5.5');
    const { s, saveRun } = setup(llm);
    const out = await s.run('org_a', 'run-1', { caseIds: ['g01'], platforms: ['x', 'threads'], judge: true }, llm);
    expect(llm.unused).toEqual([]);
    expect(saveRun).toHaveBeenCalledWith('org_a', [expect.objectContaining({ runId: 'run-1', caseId: 'g01', platform: 'x' }), expect.objectContaining({ platform: 'threads' })]);
    expect(out).toMatchObject({ saved: 2, skipped: [] });
  });

  it('AR-8.2 with no AI key nothing starts and the reason is plain', async () => {
    const { s } = setup(null);
    await expect(s.start('org_a', { judge: false })).rejects.toThrow(/AI key/);
  });

  it('NEXT-5 an unknown case or platform is refused before any model call', async () => {
    const llm = new RecordedLlm([]);
    const { s } = setup(llm);
    await expect(s.start('org_a', { caseIds: ['nope'], judge: false })).rejects.toThrow(/nope/);
    await expect(s.start('org_a', { platforms: ['myspace'], judge: false })).rejects.toThrow(/myspace/);
    expect(llm.calls).toEqual([]);
  });

  it('NEXT-5 / AR-0.1 the result reads the run for the organization and sums the scores per platform', async () => {
    const { s, getRun } = setup(new RecordedLlm([]));
    const r = await s.result('org_b', 'run-9');
    expect(getRun).toHaveBeenCalledWith('org_b', 'run-9');
    expect(r.byPlatform).toEqual({ x: { total: 6, max: 6, cases: 1 }, threads: { total: 3, max: 6, cases: 1 } });
  });
});
