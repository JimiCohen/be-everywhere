'use client';

import React, { FC, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/react/form/button';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import type { ScheduleChannelItem } from './schedule';

interface OwnPost {
  id: string;
  text: string;
  picture: string | null;
  at: string | null;
  permalink: string | null;
}

/** Asked at the platform once a channel is chosen and on a click; the server stores none of it. */
const useOwnPosts = (channelId: string | null) => {
  const fetch = useFetch();
  return useSWR<OwnPost[]>(
    channelId ? `/postonce/schedule/channels/${channelId}/posts` : null,
    async (url: string) => {
      const res = await fetch(url);
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || 'The posts could not be loaded. Try again in a minute.');
      return body;
    },
    { revalidateOnFocus: false, revalidateIfStale: false, shouldRetryOnError: false }
  );
};

export const OwnPostList: FC<{ posts: OwnPost[]; platformName: string }> = ({ posts, platformName }) =>
  posts.length ? (
    <div className="flex flex-col">
      {posts.map((p) => (
        <div key={p.id} className="flex gap-[12px] border-b border-newTableBorder py-[10px]">
          {p.picture ? <img src={p.picture} alt="" referrerPolicy="no-referrer" className="w-[72px] h-[72px] object-cover rounded-[8px] shrink-0" /> : null}
          <div className="flex flex-col gap-[4px] min-w-0 text-[13px]">
            {p.at ? <div className="opacity-80">{new Date(p.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</div> : null}
            <div className="whitespace-pre-wrap break-words">{p.text || 'No words'}</div>
            {p.permalink ? (
              <a className="underline self-start" href={p.permalink} target="_blank" rel="noopener noreferrer">
                Open on {platformName}
              </a>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  ) : (
    <div className="opacity-80 text-[13px]">{platformName} lists no posts for this account.</div>
  );

/** The latest posts of an account, made here or not (D-209). Only for the platforms that list them. */
export const OwnPosts: FC<{ channels: ScheduleChannelItem[] }> = ({ channels }) => {
  const [chosen, setChosen] = useState<string | null>(null);
  const posts = useOwnPosts(chosen);
  const offered = channels.filter((c) => c.ownPosts && c.ready);
  const channel = offered.find((c) => c.id === chosen);
  if (!offered.length) return null;
  return (
    <div className="flex flex-col gap-[8px]">
      <div className="flex flex-col">
        <div className="text-[16px] font-[600]">On your accounts now</div>
        <div className="text-[13px] opacity-80">The latest posts, as the platform lists them; it may leave some out, such as reels. Choose an account to see them.</div>
      </div>
      <div className="flex flex-wrap gap-[8px]">
        {offered.map((c) => (
          <Button key={c.id} secondary={c.id !== chosen} className="border border-textItemBlur" aria-pressed={c.id === chosen} onClick={() => setChosen(c.id)}>
            {c.platformName} · {c.name}
          </Button>
        ))}
      </div>
      {!channel ? null : posts.isValidating ? (
        <LoadingComponent />
      ) : posts.error ? (
        <div className="text-[13px] text-red-700 dark:text-red-400">{posts.error.message}</div>
      ) : (
        <OwnPostList posts={posts.data ?? []} platformName={channel.platformName} />
      )}
      {channel && !posts.isValidating ? (
        <button type="button" className="text-[13px] underline self-start" onClick={() => posts.mutate()}>
          Read them again
        </button>
      ) : null}
    </div>
  );
};
