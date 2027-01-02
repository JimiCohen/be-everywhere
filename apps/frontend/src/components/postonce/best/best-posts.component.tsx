'use client';

import React, { FC, useCallback, useState } from 'react';
import useSWR from 'swr';
import Link from 'next/link';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { useScheduleChannels } from '@gitroom/frontend/components/postonce/schedule/schedule.component';
import { useComposeStatus } from '@gitroom/frontend/components/postonce/schedule/master-post.component';
import { browserTimeZone, defaultLocalTime } from '@gitroom/frontend/components/postonce/schedule/schedule';
import { notThereYet, savedWords, whereWords, type BestPost, type BestPostList, type ReuseResult } from './best-posts';

/** How many are shown at first. */
const FIRST = 10;

/** Asked at the platforms once a channel is chosen and on a click; the server stores none of it. */
const useBestPosts = (channelId: string | null) => {
  const fetch = useFetch();
  return useSWR<BestPostList>(
    channelId ? `/postonce/best/${channelId}` : null,
    async (url: string) => {
      const res = await fetch(url);
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || 'The posts could not be loaded. Try again in a minute.');
      return body;
    },
    { revalidateOnFocus: false, revalidateOnReconnect: false, revalidateIfStale: false, shouldRetryOnError: false }
  );
};

export const BestPostRow: FC<{
  post: BestPost;
  channels: BestPostList['channels'];
  platformName: string;
  busy: boolean;
  /** what is said about the draft made from it */
  saved?: string[];
  onUse: (integrationIds: string[]) => Promise<void>;
}> = ({ post, channels, platformName, busy, saved, onUse }) => {
  const [chosen, setChosen] = useState(() => notThereYet(post));
  const [saving, setSaving] = useState(false);
  const use = useCallback(async () => {
    setSaving(true);
    try {
      await onUse(chosen);
    } finally {
      setSaving(false);
    }
  }, [onUse, chosen]);
  return (
    <div className="flex flex-col gap-[10px] border border-newTableBorder rounded-[8px] p-[12px]">
      <div className="flex gap-[12px]">
        {post.picture ? <img src={post.picture} alt="" referrerPolicy="no-referrer" className="w-[72px] h-[72px] object-cover rounded-[8px] shrink-0" /> : null}
        <div className="flex flex-col gap-[4px] min-w-0 text-[13px]">
          <div className="flex flex-wrap gap-x-[12px] text-[14px] font-[600]">
            {post.numbers.length ? (
              post.numbers.map((n) => (
                <span key={n.name}>
                  {n.count.toLocaleString('en-GB')} {n.name}
                </span>
              ))
            ) : (
              <span>{post.unread ? 'The numbers of this post could not be read now' : `${platformName} gives no numbers for this post`}</span>
            )}
          </div>
          {post.at ? <div className="opacity-80">{new Date(post.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</div> : null}
          <div className="whitespace-pre-wrap break-words line-clamp-4">{post.text || 'No words'}</div>
          {post.permalink ? (
            <a className="underline self-start" href={post.permalink} target="_blank" rel="noopener noreferrer">
              Open on {platformName}
            </a>
          ) : null}
        </div>
      </div>
      {!channels.length ? null : !post.text.trim() ? (
        <div className="text-[13px] opacity-80">This post has no words to start from, so it cannot be used on other channels here.</div>
      ) : (
        <>
          <div className="flex flex-wrap gap-[8px]">
            {channels.map((c) => {
              const where = post.where.find((w) => w.integrationId === c.id);
              return (
                <div key={c.id} className="flex flex-col text-[13px] border border-newTableBorder rounded-[8px] px-[10px] py-[6px]">
                  <label className="flex items-start gap-[6px] cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-[3px]"
                      disabled={busy || !!saved}
                      checked={chosen.includes(c.id)}
                      onChange={(e) => setChosen((ids) => (e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id)))}
                    />
                    <span className="flex flex-col">
                      <span>
                        {c.platformName} · {c.name}
                      </span>
                      <span className="text-[12px] opacity-80">{whereWords(where?.status ?? 'unknown', c.platformName)}</span>
                    </span>
                  </label>
                  {where?.permalink ? (
                    <a className="text-[12px] underline self-start ms-[19px]" href={where.permalink} target="_blank" rel="noopener noreferrer">
                      Open it
                    </a>
                  ) : null}
                </div>
              );
            })}
          </div>
          {saved ? (
            <div className="flex flex-col gap-[2px] text-[13px]">
              {saved.map((line) => (
                <div key={line}>{line}</div>
              ))}
              <Link href="/postonce/schedule" className="underline self-start py-[4px]">
                Open your drafts
              </Link>
            </div>
          ) : (
            <Button className="self-start" disabled={busy || !chosen.length} loading={saving} onClick={use}>
              Use it on {chosen.length === 1 ? 'this channel' : chosen.length ? `these ${chosen.length} channels` : 'other channels'}
            </Button>
          )}
        </>
      )}
    </div>
  );
};

/** What did best on an account, by the platform's own numbers, and the same post for the other channels as a draft (D-228). */
export const BestPostsComponent: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const channels = useScheduleChannels();
  const status = useComposeStatus();
  const [chosen, setChosen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  // kept while the page is open, so that another look at the posts does not offer the same draft twice
  const [saved, setSaved] = useState<Record<string, string[]>>({});
  const offered = channels.data?.filter((c) => c.bestPosts && c.ready) ?? [];
  const others = channels.data?.filter((c) => !c.bestPosts) ?? [];
  const again = channels.data?.filter((c) => c.bestPosts && !c.ready) ?? [];
  const channel = offered.find((c) => c.id === chosen) ?? offered[0];
  const best = useBestPosts(channel?.id ?? null);

  const use = useCallback(
    async (postId: string, integrationIds: string[]) => {
      setBusy(true);
      try {
        const timeZone = browserTimeZone();
        const res = await fetch(`/postonce/best/${channel?.id}/draft`, {
          method: 'POST',
          body: JSON.stringify({ postId, integrationIds, timeZone, localTime: defaultLocalTime(new Date(), timeZone) }),
        });
        const body = await res.json().catch(() => null);
        if (res.ok) return setSaved((all) => ({ ...all, [`${channel?.id} ${postId}`]: savedWords(body as ReuseResult, integrationIds.length) }));
        toaster.show(typeof body?.message === 'string' ? body.message : 'That did not work. Nothing was saved. Try again in a minute.', 'warning');
      } finally {
        setBusy(false);
      }
    },
    [fetch, toaster, channel?.id]
  );

  const names = (list: { platformName: string; name: string }[]) => list.map((c) => `${c.platformName} · ${c.name}`).join(', ');
  const posts = best.data?.posts ?? [];
  return (
    <div className="flex flex-col gap-[16px] text-textColor max-w-[1100px]">
      <div className="flex flex-col">
        <div className="text-[20px] font-[600]">Best posts</div>
        <div className="text-[13px] opacity-80">
          See what did best on an account, and use it on your other channels. {status.data?.ai ? 'Each channel gets its own version, saved as a draft.' : 'It is saved as a draft with the same words for each channel, for you to change.'} Nothing is posted until you
          approve it.
        </div>
      </div>
      {channels.isLoading ? (
        <LoadingComponent />
      ) : channels.error ? (
        <div className="text-red-700 dark:text-red-400">Could not load your channels. Refresh the page to try again.</div>
      ) : (
        <>
          {offered.length ? (
            <div className="flex flex-wrap gap-[8px]">
              {offered.map((c) => (
                <Button
                  key={c.id}
                  secondary={c.id !== channel?.id}
                  className="border border-textItemBlur"
                  aria-pressed={c.id === channel?.id}
                  disabled={busy}
                  onClick={() => {
                    setChosen(c.id);
                    setAll(false);
                  }}
                >
                  {c.platformName} · {c.name}
                </Button>
              ))}
            </div>
          ) : (
            <div className="text-[13px] opacity-80">
              None of your channels gives numbers yet.{' '}
              <Link href="/launches" className="underline">
                Connect one on the Calendar page
              </Link>
              .
            </div>
          )}
          {again.length ? <div className="text-[13px] opacity-80">Reconnect first: {names(again)}.</div> : null}
          {others.length ? <div className="text-[13px] opacity-80">No numbers here yet for: {names(others)}.</div> : null}
        </>
      )}
      {!channel ? null : best.isValidating ? (
        <LoadingComponent />
      ) : best.error ? (
        <div className="text-[13px] text-red-700 dark:text-red-400">{best.error.message}</div>
      ) : !posts.length ? (
        <div className="opacity-80 text-[13px]">No posts to show here. Replies, reposts and posts that are not public are left out.</div>
      ) : (
        <>
          <div className="text-[13px] opacity-80">
            {posts.length === 1 ? `The one post ${channel.platformName} gives us.` : `The latest ${posts.length} posts ${channel.platformName} gives us, best first, by ${best.data?.by}.`}{' '}
            {best.data ? `Read at ${new Date(best.data.readAt).toLocaleTimeString('en-GB', { timeStyle: 'short' })}.` : ''}
          </div>
          {posts.slice(0, all ? undefined : FIRST).map((p) => (
            <BestPostRow
              key={`${channel.id} ${p.id}`}
              post={p}
              channels={best.data?.channels ?? []}
              platformName={channel.platformName}
              busy={busy}
              saved={saved[`${channel.id} ${p.id}`]}
              onUse={(ids) => use(p.id, ids)}
            />
          ))}
          {!all && posts.length > FIRST ? (
            <button type="button" className="text-[13px] underline self-start py-[4px]" onClick={() => setAll(true)}>
              Show the other {posts.length - FIRST}
            </button>
          ) : null}
        </>
      )}
      {channel && !best.isValidating ? (
        <button type="button" disabled={busy} className="text-[13px] underline self-start py-[4px] disabled:opacity-50" onClick={() => best.mutate()}>
          Read them again
        </button>
      ) : null}
    </div>
  );
};
