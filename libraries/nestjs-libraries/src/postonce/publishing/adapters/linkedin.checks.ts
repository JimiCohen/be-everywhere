import type { LookupResult, VerifyResult } from '../adapter';
import { classifyThrown, platformWords, type PublishFailure } from '../errors';
import { isArmed, type CheckContext, type PlatformChecks } from './upstream.adapter';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * LinkedIn personal profile. Reading a member's posts back needs
 * `r_member_social`, a restricted permission LinkedIn grants to approved apps
 * only (learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api,
 * read 2026-12-16). PostOnce connects with `w_member_social`, so it cannot
 * look a post up or fetch it: a lookup is never certain, and a published post
 * is handed to the owner to confirm instead of being marked verified (AR-2.10).
 */

export const linkedinPermalink = (urn: string) => `https://www.linkedin.com/feed/update/${urn}/`;

const REFUSED = [400, 403, 422];

export function linkedinChecks(): PlatformChecks {
  return {
    platform: 'linkedin',
    displayName: 'LinkedIn',
    mediaFormats: ['image', 'carousel', 'video'],
    // the provider announces the call first (attempting), has that confirmed, and only then makes the post
    publishes: (pendingData) => isArmed(pendingData),

    refusalIsFinal: true,

    /** The post is one call. LinkedIn's own JSON with one of these statuses is a refusal; whatever else is not explained is unclear. */
    failure(err: unknown, called?: boolean): PublishFailure | null {
      const f = classifyThrown(err, 'LinkedIn');
      if (f.reconnect) return f;
      if (!called || f.class !== 'permanent') return null;
      const said = (f.raw.body as { platform?: { status?: unknown } } | undefined)?.platform;
      const { httpStatus } = f.raw;
      if (REFUSED.includes(httpStatus ?? 0) && REFUSED.includes(said?.status as number)) return f;
      const words = platformWords(err);
      const reason = words ? `LinkedIn answered: "${words}".` : `LinkedIn answered${httpStatus ? ` with error ${httpStatus}` : ' with an error'}.`;
      return { ...f, mayHavePosted: true, reason };
    },

    async lookup(_ctx: CheckContext): Promise<LookupResult> {
      return { kind: 'not_found', certain: false, never: true, raw: { code: 'read_not_permitted', body: { note: 'LinkedIn needs r_member_social to read member posts' } } };
    },

    async verify(_ctx: CheckContext, urn: string): Promise<VerifyResult> {
      return {
        kind: 'unverifiable',
        permalink: linkedinPermalink(urn),
        reason: `LinkedIn accepted the post, but it does not let ${BRAND.name} read your posts back, so ${BRAND.name} cannot confirm it is live.`,
        userHint: 'Open the link. If the post is there, mark it as posted. If it is not, post it on LinkedIn by hand and mark it as posted, or skip it.',
        raw: { code: 'read_not_permitted', body: { urn } },
      };
    },
  };
}
