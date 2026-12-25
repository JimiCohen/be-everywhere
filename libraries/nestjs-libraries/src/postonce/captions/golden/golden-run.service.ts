import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CaptionBriefRepository } from '../brief-cache.repository';
import { CaptionLlm } from '../llm/caption-llm.service';
import type { LlmClient } from '../llm/llm';
import { VoiceProfileService } from '../../voice/voice-profile.service';
import { GOLDEN_CASES, TIER_1 } from './golden-set';
import { GoldenScoreRepository } from './golden-score.repository';
import { runGoldenSet } from './run';

export interface GoldenRunOptions {
  caseIds?: string[];
  platforms?: string[];
  /** also ask the model to grade nativeness, hook and voice */
  judge: boolean;
}

const KEEP_RUNS = 20;

type RunState = { organizationId: string; state: 'running' | 'done' | 'failed'; error?: string; skipped?: { caseId: string; platform: string; reason: string }[] };

/**
 * Runs the golden set (NEXT step 5) with the app's model client and stores the scores.
 * A full run is many model calls, so it runs in the background; the result is read by run ID.
 * One run at a time per organization, since every call costs money.
 */
@Injectable()
export class GoldenRunService {
  private readonly runs = new Map<string, RunState>();

  constructor(
    private _scores: GoldenScoreRepository,
    private _voice: VoiceProfileService,
    private _briefs: CaptionBriefRepository,
    private _llm: CaptionLlm,
  ) {}

  async start(organizationId: string, opts: GoldenRunOptions) {
    this.pick(opts);
    const llm = this._llm.client();
    if (!llm) throw new HttpException('The golden set needs the AI key, which is not set up yet. Nothing was run.', 409);
    if ([...this.runs.values()].some((r) => r.organizationId === organizationId && r.state === 'running'))
      throw new HttpException('A golden run is already going. Wait for it to finish.', 409);
    const runId = `golden_${new Date().toISOString().slice(0, 10)}_${randomUUID().slice(0, 8)}`;
    // keep the latest finished runs' state only; stored scores stay readable by run ID either way
    for (const [id, r] of this.runs) if (this.runs.size >= KEEP_RUNS && r.state !== 'running') this.runs.delete(id);
    this.runs.set(runId, { organizationId, state: 'running' });
    this.run(organizationId, runId, opts, llm).then(
      ({ skipped }) => this.runs.set(runId, { organizationId, state: 'done', skipped }),
      (e) => this.runs.set(runId, { organizationId, state: 'failed', error: e instanceof Error ? e.message : String(e) }),
    );
    return { runId };
  }

  async run(organizationId: string, runId: string, opts: GoldenRunOptions, llm: LlmClient) {
    const { cases, platforms } = this.pick(opts);
    const out = await runGoldenSet({
      llm,
      runId,
      cases,
      platforms,
      voice: await this._voice.get(organizationId),
      cache: this._briefs.forOrganization(organizationId),
      judge: opts.judge,
    });
    await this._scores.saveRun(organizationId, out.rows);
    return { saved: out.rows.length, skipped: out.skipped };
  }

  async result(organizationId: string, runId: string) {
    const live = this.runs.get(runId);
    const state = live && live.organizationId === organizationId ? live : undefined;
    const rows = await this._scores.getRun(organizationId, runId);
    const byPlatform: Record<string, { total: number; max: number; cases: number }> = {};
    for (const r of rows) {
      const s = r.scores as { total?: number; max?: number };
      const p = (byPlatform[r.platform] ??= { total: 0, max: 0, cases: 0 });
      p.total += s.total ?? 0;
      p.max += s.max ?? 0;
      p.cases += 1;
    }
    return { runId, state: state?.state ?? (rows.length ? 'done' : 'unknown'), error: state?.error ?? null, skipped: state?.skipped ?? [], byPlatform, rows };
  }

  private pick(opts: GoldenRunOptions) {
    const unknownCase = opts.caseIds?.find((id) => !GOLDEN_CASES.some((c) => c.id === id));
    if (unknownCase) throw new HttpException(`There is no golden case "${unknownCase}".`, 400);
    const unknownPlatform = opts.platforms?.find((p) => !(TIER_1 as readonly string[]).includes(p));
    if (unknownPlatform) throw new HttpException(`"${unknownPlatform}" is not in the golden set. Use one of ${TIER_1.join(', ')}.`, 400);
    return {
      cases: opts.caseIds?.length ? GOLDEN_CASES.filter((c) => opts.caseIds!.includes(c.id)) : GOLDEN_CASES,
      platforms: (opts.platforms?.length ? opts.platforms : [...TIER_1]) as (typeof TIER_1)[number][],
    };
  }
}
