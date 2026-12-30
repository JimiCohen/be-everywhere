import type { FC } from 'react';
import { InstagramPosting } from './instagram-posting.component';
import { ThreadsPosting } from './threads-posting.component';
import { YouTubePosting, youtubeMissing } from './youtube-posting.component';
import { TikTokPosting, tiktokMissing } from './tiktok-posting.component';

/** What a platform's own posting screen gets: what the account may choose now, as the server read it, and the choices so far (D-183). */
export interface PostingScreenProps {
  options: Record<string, unknown>;
  choices: Record<string, unknown>;
  onChange: (choices: Record<string, unknown>) => void;
}

/** One entry for each platform with choices of its own before a post. The server decides again on Check and on Schedule. */
export const POSTING_SCREENS: Record<string, { Screen: FC<PostingScreenProps>; missing: (choices: Record<string, unknown>) => string | null }> = {
  tiktok: { Screen: TikTokPosting, missing: tiktokMissing },
  // collaborators are optional, so nothing is ever missing; the server says what is wrong with a name
  instagram: { Screen: InstagramPosting, missing: () => null },
  threads: { Screen: ThreadsPosting, missing: () => null },
  youtube: { Screen: YouTubePosting, missing: youtubeMissing },
};

/** What is still to be chosen on the platform's posting screen; null when nothing is, or when it has none. */
export const missingChoice = (platform: string, choices: Record<string, unknown> | undefined) => POSTING_SCREENS[platform]?.missing(choices ?? {}) ?? null;
