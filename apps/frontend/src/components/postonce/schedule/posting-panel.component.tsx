'use client';

import React, { FC } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/react/form/button';
import { POSTING_SCREENS } from './posting-screens';
import type { ScheduleChannelItem } from './schedule';

type PostingAnswer = { available: true; options: Record<string, unknown> } | { available: false; reason: string };

/** Read from the platform each time the screen opens; the server stores none of it. */
const usePostingOptions = (channelId: string) => {
  const fetch = useFetch();
  return useSWR<PostingAnswer>(
    `/postonce/schedule/channels/${channelId}/posting`,
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Failed to load what this account can choose');
      return res.json();
    },
    { revalidateOnFocus: false }
  );
};

/** The posting screen of a platform that has one, or why this account cannot post now. */
export const PostingPanel: FC<{
  channel: ScheduleChannelItem;
  choices: Record<string, unknown>;
  onChange: (choices: Record<string, unknown>) => void;
}> = ({ channel, choices, onChange }) => {
  const answer = usePostingOptions(channel.id);
  const Screen = POSTING_SCREENS[channel.platform]?.Screen;
  if (!Screen) return null;
  if (answer.data?.available) return <Screen options={answer.data.options} choices={choices} onChange={onChange} />;
  if (answer.isLoading) return <div className="text-[13px] opacity-70">Asking {channel.platformName} what this account can post.</div>;
  return (
    <div className="flex flex-wrap items-center gap-[10px] text-[13px] text-red-700 dark:text-red-400">
      {answer.data && 'reason' in answer.data ? answer.data.reason : `Could not ask ${channel.platformName} what this account can post.`}
      <Button secondary className="border border-textItemBlur !h-[34px] text-[13px]" loading={answer.isValidating} onClick={() => answer.mutate()}>
        Try again
      </Button>
    </div>
  );
};
