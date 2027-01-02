import { preflightAlerts, type PreflightProblem } from '../alerts/alerts';
import type { AdapterLookup } from './adapter';
import { assertTransition } from './states';
import type { PublishingStore, TargetRecord } from './store';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Preflight (AR-2.11): 24 h and 15 min before the scheduled time, check that
 * the token is valid, the renditions are reachable, the quota has room and
 * the variant is valid against the current profile. A failure alerts the
 * owner; the target stays scheduled so a fix in time still lets it go out.
 * A check that cannot run counts as failed, never as passed (D-023).
 */

export const PREFLIGHT_DAY_MS = 24 * 3600_000;
export const PREFLIGHT_FINAL_MS = 15 * 60_000;

export interface PreflightChecker {
  check(target: TargetRecord): Promise<PreflightProblem[]>;
}

/** A post that waits and was never tried can be changed (D-226); one that was tried can only be cancelled (D-171). */
export const WRITE_AGAIN = 'To change it, open Schedule and choose Change at this post. If Change is not there, cancel it and write it again.';

export interface TokenFacts {
  disabled: boolean;
  deleted: boolean;
  refreshNeeded: boolean;
  inBetweenSteps: boolean;
  health: string | null;
  refreshable: boolean;
  expiresAt: Date | null;
}

export function tokenProblem(name: string, f: TokenFacts, dueAt: Date): PreflightProblem | null {
  if (f.deleted) return { check: 'token', reason: `The ${name} account is disconnected.`, userHint: `Connect ${name} again, then write this post again in Schedule.` };
  if (f.disabled) return { check: 'token', reason: `The ${name} account is turned off in ${BRAND.name}.`, userHint: `Turn the ${name} account back on.` };
  if (f.refreshNeeded || f.inBetweenSteps || f.health === 'broken') {
    return { check: 'token', reason: `The ${name} connection needs to be renewed.`, userHint: `Reconnect your ${name} account.` };
  }
  if (!f.refreshable && f.expiresAt && f.expiresAt <= dueAt) {
    return { check: 'token', reason: `The ${name} connection expires before this post's time.`, userHint: `Reconnect your ${name} account before then.` };
  }
  return null;
}

export function renditionProblem(name: string, checks: { url: string; ok: boolean; status?: number }[]): PreflightProblem | null {
  const bad = checks.filter((c) => !c.ok);
  if (!bad.length) return null;
  return {
    check: 'rendition',
    reason: `${bad.length} media file${bad.length > 1 ? 's' : ''} for ${name} could not be reached${bad[0].status ? ` (error ${bad[0].status})` : ''}.`,
    userHint: `Upload the media again. ${WRITE_AGAIN}`,
  };
}

export function quotaProblem(
  name: string,
  limits: { id: string; limit: number; windowSec: number }[],
  used: Record<string, number | undefined>,
): PreflightProblem | null {
  for (const l of limits) {
    const n = used[l.id];
    if (n === undefined) {
      return { check: 'quota', reason: `${BRAND.name} could not count the ${name} posting limit (${l.id}).`, userHint: `Nothing to do yet; ${BRAND.name} checks again before the post goes out.` };
    }
    if (n >= l.limit) {
      const hours = Math.round(l.windowSec / 3600);
      return {
        check: 'quota',
        reason: `${name} allows ${l.limit} posts per ${hours} h on this account and ${n} are already used.`,
        userHint: 'To post at another time, open Schedule and choose Change at this post. If Change is not there, cancel it and write it again.',
      };
    }
  }
  return null;
}

export function variantProblem(
  name: string,
  v: {
    enabled: boolean;
    variantProfileVersion: number;
    currentProfileVersion: number;
    validation: { ok?: boolean; issues: { severity: string; message: string }[] } | null;
  },
): PreflightProblem | null {
  if (!v.enabled) return { check: 'variant', reason: `The ${name} version of this post is switched off.`, userHint: WRITE_AGAIN };
  if (v.variantProfileVersion !== v.currentProfileVersion) {
    return { check: 'variant', reason: `${name}'s rules changed since this version was written.`, userHint: `It is still sent as it is. ${WRITE_AGAIN}` };
  }
  if (!v.validation || !Array.isArray(v.validation.issues)) return { check: 'variant', reason: `The ${name} version has not been checked.`, userHint: WRITE_AGAIN };
  const blocks = v.validation.issues.filter((i) => i.severity === 'block');
  // a version scheduled before D-160 was stored without `ok`: its issues decide
  if (v.validation.ok === false || blocks.length) {
    return { check: 'variant', reason: `The ${name} version breaks a rule: ${blocks.map((b) => b.message).join(' ') || 'see the post.'}`, userHint: WRITE_AGAIN };
  }
  return null;
}

export class PreflightRunner {
  constructor(
    private readonly deps: {
      store: PublishingStore;
      checker: PreflightChecker;
      adapters: AdapterLookup;
      clock?: () => Date;
      baseUrl: string;
    },
  ) {}

  async tick(limit = 100) {
    const { store } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result = { checked: 0, failed: 0, errors: [] as { targetId: string; message: string }[] };

    for (const stage of ['day', 'final'] as const) {
      const horizon = stage === 'day' ? PREFLIGHT_DAY_MS : PREFLIGHT_FINAL_MS;
      for (const t of await store.listPreflightDue(now, horizon, stage, limit)) {
        try {
          // too close for the 24 h check: the 15 min check covers it
          if (stage === 'day' && t.dueAt && t.dueAt.getTime() - now.getTime() <= PREFLIGHT_FINAL_MS) {
            await store.markPreflight(t, 'day', now);
            continue;
          }
          result.checked++;
          const problems = await this.deps.checker.check(t).catch((e: unknown): PreflightProblem[] => [
            {
              check: 'token',
              reason: `${BRAND.name} could not run its checks (${e instanceof Error ? e.message : 'unknown error'}).`,
              userHint: `Nothing to do yet; ${BRAND.name} checks again before the post goes out.`,
            },
          ]);

          if (problems.length) {
            // a post that was changed in the meantime gets its own check, so nothing is said about the old version (D-226)
            const written = await store.markPreflight(
              t,
              stage,
              now,
              preflightAlerts({
                target: t,
                platformName: this.deps.adapters.displayName(t.platform),
                stage,
                dueAt: t.dueAt!,
                problems,
                baseUrl: this.deps.baseUrl,
              }),
            );
            if (written) result.failed++;
            continue;
          }

          if (stage === 'final' && t.state === 'scheduled') {
            assertTransition('scheduled', 'preflight_passed');
            await store.transition({
              targetId: t.id,
              from: 'scheduled',
              to: 'preflight_passed',
              actor: 'preflight',
              note: 'final preflight passed',
              checked: t,
              patch: { preflightFinalAt: now },
            });
          } else {
            await store.markPreflight(t, stage, now);
          }
        } catch (e) {
          result.errors.push({ targetId: t.id, message: e instanceof Error ? e.message : String(e) });
        }
      }
    }
    return result;
  }
}
