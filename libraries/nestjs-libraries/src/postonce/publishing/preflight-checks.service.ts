import { Injectable } from '@nestjs/common';
import { getSsrfSafeFetch } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import type { PreflightProblem } from '../alerts/alerts';
import { getProfile } from '../profiles';
import { WRITE_AGAIN, quotaProblem, renditionProblem, tokenProblem, variantProblem, type PreflightChecker } from './preflight';
import { PreflightRepository } from './preflight.repository';
import type { TargetRecord } from './store';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

const HEAD_TIMEOUT_MS = 10_000;

/** The four preflight checks (AR-2.11) against live data. Each check that cannot run reports a problem (D-023). */
@Injectable()
export class PreflightChecksService implements PreflightChecker {
  constructor(private _repository: PreflightRepository) {}

  private async reachable(url: string): Promise<{ url: string; ok: boolean; status?: number }> {
    try {
      const res = await getSsrfSafeFetch()(url, { method: 'HEAD', signal: AbortSignal.timeout(HEAD_TIMEOUT_MS) });
      return { url, ok: res.ok, status: res.status };
    } catch {
      return { url, ok: false };
    }
  }

  async check(target: TargetRecord): Promise<PreflightProblem[]> {
    const facts = await this._repository.facts(target.id);
    const profile = getProfile(target.platform);
    const name = profile?.displayName ?? target.platform;
    if (!facts) return [{ check: 'variant', reason: `The ${name} post could not be found.`, userHint: 'Write it again in Schedule.' }];
    const problems: PreflightProblem[] = [];

    const token = tokenProblem(
      name,
      {
        disabled: facts.integration.disabled,
        deleted: !!facts.integration.deletedAt,
        refreshNeeded: facts.integration.refreshNeeded,
        inBetweenSteps: facts.integration.inBetweenSteps,
        health: facts.integration.poHealth?.state ?? null,
        refreshable: profile?.tokens.refreshable.value ?? true,
        expiresAt: facts.integration.tokenExpiration,
      },
      target.dueAt ?? new Date(),
    );
    if (token) problems.push(token);

    const media = await this._repository.mediaUrls(target.organizationId, facts.postImage, target.platform, facts.variant.format);
    const rendition = media
      ? renditionProblem(name, await Promise.all(media.map((u) => this.reachable(u))))
      : { check: 'rendition' as const, reason: `The media list of the ${name} post could not be read.`, userHint: WRITE_AGAIN };
    if (rendition) problems.push(rendition);

    if (!profile) {
      problems.push({ check: 'variant', reason: `${BRAND.name} has no rules for ${name} yet.`, userHint: 'Post it yourself, and cancel this post in Schedule.' });
      return problems;
    }

    const limits = profile.rateLimits
      .filter((l) => l.scope === 'account' || l.scope === 'user')
      .map((l) => ({ id: l.id, limit: l.limit.value, windowSec: l.windowSec }));
    const used: Record<string, number> = {};
    for (const l of limits) {
      used[l.id] = await this._repository.postsInWindow(target.integrationId, target.id, target.dueAt ?? new Date(), l.windowSec);
    }
    const quota = quotaProblem(name, limits, used);
    if (quota) problems.push(quota);

    const variant = variantProblem(name, {
      enabled: facts.variant.enabled,
      variantProfileVersion: facts.variant.profileVersion,
      currentProfileVersion: profile.profileVersion,
      validation: (facts.variant.validation as { ok?: boolean; issues: { severity: string; message: string }[] } | null) ?? null,
    });
    if (variant) problems.push(variant);

    return problems;
  }
}
