import type { LookupResult, VerifyResult } from '../adapter';
import type { CheckContext, PlatformChecks } from './upstream.adapter';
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

export function linkedinChecks(): PlatformChecks {
  return {
    platform: 'linkedin',
    displayName: 'LinkedIn',

    async lookup(_ctx: CheckContext): Promise<LookupResult> {
      return { kind: 'not_found', certain: false, raw: { code: 'read_not_permitted', body: { note: 'LinkedIn needs r_member_social to read member posts' } } };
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
