'use client';

import React, { FC } from 'react';
import type { PostingScreenProps } from './posting-screens';

/** As the server passes on Threads' answer about the account (`options` in threads.checks.ts). */
export interface ThreadsPostingOptions {
  username: string;
  /** posts through apps in the last 24 hours, and how many are allowed; null when Threads did not say */
  used: number | null;
  limit: number | null;
}

export const ThreadsPosting: FC<PostingScreenProps> = ({ options }) => {
  const o = options as unknown as ThreadsPostingOptions;
  return (
    <div className="text-[13px]">
      Posting to <span className="font-[600]">@{o.username}</span>.
      {o.used !== null && o.limit !== null ? ` Posts through apps in the last 24 hours: ${o.used} of ${o.limit}.` : ''}
    </div>
  );
};
