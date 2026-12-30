import { getProfile } from '../profiles';
import { LIVE_PLATFORMS } from '../publishing/live-platforms';

/** Who sees the posts of a platform while its review of our app is open, from the profile (AR-3.6). */
export const seenByNote = (platform: string): string | null => getProfile(platform)?.gates.seenBy?.value ?? null;

/** What a person must know about a platform before and after connecting it: "connected" alone promises too much (AR-3.6, D-202). */
export function channelNotes(platform: string): string[] {
  const seenBy = seenByNote(platform);
  return [...(seenBy ? [seenBy] : []), ...((LIVE_PLATFORMS as readonly string[]).includes(platform) ? [] : ['Not in Schedule yet'])];
}
