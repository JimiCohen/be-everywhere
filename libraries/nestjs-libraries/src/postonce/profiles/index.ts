import { PlatformProfile } from './profile.schema';
import bluesky from './bluesky.json';
import facebook from './facebook.json';
import instagram from './instagram.json';
import linkedin from './linkedin.json';
import linkedinPage from './linkedin-page.json';
import mastodon from './mastodon.json';
import pinterest from './pinterest.json';
import telegram from './telegram.json';
import threads from './threads.json';
import tiktok from './tiktok.json';
import x from './x.json';
import youtube from './youtube.json';

const raw = [bluesky, facebook, instagram, linkedin, linkedinPage, mastodon, pinterest, telegram, threads, tiktok, x, youtube];

/** Every platform profile, parsed once at load. A bad profile stops the app from starting. */
export const profiles: Readonly<Record<string, PlatformProfile>> = Object.freeze(
  Object.fromEntries(
    raw.map((p) => {
      const parsed = PlatformProfile.parse(p);
      return [parsed.platform, parsed];
    }),
  ),
);

export function getProfile(platform: string): PlatformProfile | undefined {
  return profiles[platform];
}
