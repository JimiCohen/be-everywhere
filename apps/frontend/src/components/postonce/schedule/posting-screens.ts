import type { FC } from 'react';
import { TikTokPosting, tiktokMissing } from './tiktok-posting.component';

/** What a platform's own posting screen gets: what the account may choose now, as the server read it, and the choices so far (D-183). */
export interface PostingScreenProps {
  options: Record<string, unknown>;
  choices: Record<string, unknown>;
  onChange: (choices: Record<string, unknown>) => void;
}

/** One entry for each platform whose rules ask for choices before a post. The server decides again on Check and on Schedule. */
export const POSTING_SCREENS: Record<string, { Screen: FC<PostingScreenProps>; missing: (choices: Record<string, unknown>) => string | null }> = {
  tiktok: { Screen: TikTokPosting, missing: tiktokMissing },
};

/** What is still to be chosen on the platform's posting screen; null when nothing is, or when it has none. */
export const missingChoice = (platform: string, choices: Record<string, unknown> | undefined) => POSTING_SCREENS[platform]?.missing(choices ?? {}) ?? null;
