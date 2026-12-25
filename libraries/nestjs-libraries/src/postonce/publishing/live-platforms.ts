import { getProfile } from '../profiles';

/**
 * What the public landing page may say about platforms (D-151).
 *
 * `LIVE_PLATFORMS` are the platforms with a publisher (`livePublishAdapters`,
 * PLAN row 5); a test keeps the two in step. Having a publisher is not the
 * same as working: a platform is called working only once it is in
 * `PROVEN_ON_LIVE`, which records a real post sent from the live site and then
 * read back from the platform, or confirmed by the owner where the platform
 * cannot be read (D-071, D-072). Add an entry when the smoke test passes
 * (docs/SMOKE-PHASE5.md part 2), with the day and the post's link, never
 * before. Remove it if the platform's keys are taken off the server.
 */
export const LIVE_PLATFORMS = ['bluesky', 'x', 'linkedin', 'mastodon', 'telegram'] as const;

export type LivePlatform = (typeof LIVE_PLATFORMS)[number];

export interface ProvenPlatform {
  platform: LivePlatform;
  /** the day the real post was checked, YYYY-MM-DD */
  verifiedOn: string;
  /** the post's link, or what the owner confirmed */
  evidence: string;
}

/** Empty until a real post has gone out from the live site: none has yet (2026-12-24). */
export const PROVEN_ON_LIVE: ProvenPlatform[] = [];

/** The names the landing page shows, as each platform's profile spells them. */
export function landingPlatforms(proven: ProvenPlatform[] = PROVEN_ON_LIVE): { working: string[]; building: string[] } {
  const provenNames = new Set<string>(proven.map((entry) => entry.platform));
  const name = (platform: LivePlatform) => getProfile(platform)?.displayName ?? platform;
  return {
    working: LIVE_PLATFORMS.filter((platform) => provenNames.has(platform)).map(name),
    building: LIVE_PLATFORMS.filter((platform) => !provenNames.has(platform)).map(name),
  };
}
