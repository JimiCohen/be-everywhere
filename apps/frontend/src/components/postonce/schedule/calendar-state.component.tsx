'use client';

import React, { FC } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { listRefreshMs, stateLabel, type ScheduledItem } from './schedule';

export const useScheduledPosts = (enabled = true) => {
  const fetch = useFetch();
  return useSWR<ScheduledItem[]>(
    enabled ? '/postonce/schedule' : null,
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Failed to load scheduled posts');
      return res.json();
    },
    { refreshInterval: (data) => listRefreshMs(data, new Date()) }
  );
};

/**
 * The Schedule item behind a calendar card, if it has one. A post of the
 * Schedule screen is stored in the calendar as a draft, so that only one side
 * ever sends it (D-075): only a draft has to be looked up.
 */
export const useScheduledPost = (post: { id: string; state: string }) => {
  const isDraft = post.state === 'DRAFT';
  const { data } = useScheduledPosts(isDraft);
  return isDraft ? data?.find((i) => i.postId === post.id) : undefined;
};

/** What the calendar writes above a draft: how the post really stands (D-173). */
export const CalendarState: FC<{ item?: ScheduledItem }> = ({ item }) => {
  const t = useT();
  return <>{item ? stateLabel(item.state) : t('draft', 'Draft')}: </>;
};
