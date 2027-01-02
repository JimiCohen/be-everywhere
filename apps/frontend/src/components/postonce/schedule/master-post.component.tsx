'use client';

import React, { FC, useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useMediaDirectory } from '@gitroom/react/helpers/use.media.directory';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { showMediaBox } from '@gitroom/frontend/components/media/media.component';
import { timer } from '@gitroom/helpers/utils/timer';
import { formatFor } from '@gitroom/nestjs-libraries/postonce/composer/media.pick';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { FilesOff } from './files-off';
import { composeWords, type ScheduleChannelItem } from './schedule';

export interface MasterMedia {
  id: string;
  path: string;
}

export interface ComposeStatus {
  ai: boolean;
  message: string;
  /** why no picture or video can be sent from here, when that is so (D-210) */
  filesOff: string | null;
}

interface RenditionRow {
  platform: string;
  format: string;
  status: string;
  progress: number;
  publicUrl: string | null;
  issues: { message: string }[] | null;
  probe: { info?: { width: number; height: number } } | null;
}

export const useComposeStatus = () => {
  const fetch = useFetch();
  return useSWR<ComposeStatus>('/postonce/compose/status', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load the AI status');
    return res.json();
  });
};

const useRenditions = (mediaId: string, building: boolean) => {
  const fetch = useFetch();
  return useSWR<RenditionRow[]>(
    `/postonce/media/${mediaId}/renditions`,
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Failed to load the versions of this file');
      return res.json();
    },
    { refreshInterval: (data) => (building || data?.some((r) => r.status === 'pending' || r.status === 'running') ? 3000 : 0) }
  );
};

/** The time a version job has to start before its state is believed. */
const START_MS = 6000;

const isVideo = (path: string) => /\.(mp4|mov|m4v|webm)$/i.test(path);

/** One picked file and its per-platform versions (Phase 3 renditions). */
const MediaItem: FC<{ media: MasterMedia; first: MasterMedia; count: number; channels: ScheduleChannelItem[]; onRemove: () => void }> = ({
  media,
  first,
  count,
  channels,
  onRemove,
}) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const directory = useMediaDirectory();
  const [building, setBuilding] = useState(false);
  const [starting, setStarting] = useState(false);
  const renditions = useRenditions(media.id, building);
  const firstRenditions = useRenditions(first.id, false);
  const kind = isVideo(media.path) ? 'video' : 'image';
  const targets = channels.map((c) => ({ channel: c, platform: c.platform, format: formatFor(kind, count, (f) => c.mediaFormats.includes(f)) }));
  const versionOf = (list: RenditionRow[] | undefined, t: { platform: string; format: string }) => list?.find((r) => r.platform === t.platform && r.format === t.format);
  // every picture of a carousel gets the shape of the first one, so the first one's version comes first
  const shaped = targets.map(({ platform, format }) => {
    if (format !== 'carousel' || media.id === first.id) return { platform, format };
    const made = versionOf(firstRenditions.data, { platform, format });
    const size = made?.status === 'completed' ? made.probe?.info : undefined;
    return size ? { platform, format, aspect: size.width / size.height } : null;
  });
  const waitsForFirst = shaped.includes(null);
  const running = building || (renditions.data?.some((r) => r.status === 'pending' || r.status === 'running') ?? false);

  const build = useCallback(async () => {
    setBuilding(true);
    setStarting(true);
    const res = await fetch(`/postonce/media/${media.id}/renditions`, {
      method: 'POST',
      body: JSON.stringify({ targets: shaped }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      toaster.show(body?.message || 'The versions could not be started. Try again in a minute.', 'warning');
      setBuilding(false);
      setStarting(false);
      return;
    }
    // a finished version that is made again still counts as finished until the job has picked it up
    await timer(START_MS);
    await renditions.mutate();
    setStarting(false);
  }, [fetch, media.id, shaped, toaster, renditions]);

  // keep polling until every channel's version has finished one way or the other
  const settled = targets.every((t) => ['completed', 'failed', 'paused', 'cancelled'].includes(versionOf(renditions.data, t)?.status ?? ''));
  useEffect(() => {
    if (building && !starting && settled) setBuilding(false);
  }, [building, starting, settled]);

  return (
    <div className="flex flex-col gap-[6px] border border-newTableBorder rounded-[8px] p-[10px] w-[220px]">
      {kind === 'video' ? (
        <video className="w-full h-[120px] object-cover rounded-[6px]" src={directory.set(media.path)} muted />
      ) : (
        <img className="w-full h-[120px] object-cover rounded-[6px]" src={directory.set(media.path)} alt="" />
      )}
      {targets.map((t) => {
        const c = t.channel;
        const r = versionOf(renditions.data, t);
        const label = !r
          ? 'not made yet'
          : r.status === 'completed'
            ? 'ready'
            : r.status === 'failed' || r.status === 'paused'
              ? r.issues?.[0]?.message || 'needs a look'
              : `making it, ${r.progress}%`;
        return (
          <div key={c.id} className="text-[12px] opacity-80">
            {c.platformName}: {label}
          </div>
        );
      })}
      {waitsForFirst ? <div className="text-[12px] opacity-80">Make the versions of the first picture first. The others get its shape.</div> : null}
      <div className="flex gap-[6px]">
        <Button secondary className="border border-textItemBlur !h-[32px] text-[12px]" disabled={!channels.length || running || waitsForFirst} loading={running} onClick={build}>
          Make versions
        </Button>
        <Button secondary className="border border-textItemBlur !h-[32px] text-[12px]" onClick={onRemove}>
          Remove
        </Button>
      </div>
    </div>
  );
};

/** The one master caption and media the channel versions are adapted from (Phase 2b). */
export const MasterPost: FC<{
  caption: string;
  onCaption: (caption: string) => void;
  media: MasterMedia[];
  onMedia: (media: MasterMedia[]) => void;
  channels: ScheduleChannelItem[];
  ai: ComposeStatus | undefined;
  aiError: boolean;
  adapting: boolean;
  onAdapt: () => void;
}> = ({ caption, onCaption, media, onMedia, channels, ai, aiError, adapting, onAdapt }) => {
  const guest = !!useUser()?.guestPlatforms;
  return (
    <div className="flex flex-col gap-[8px] bg-newBgColorInner border border-newTableBorder rounded-[8px] p-[16px]">
      <div className="text-[15px] font-[600]">Your post</div>
      {ai && !ai.ai ? <div className="text-[13px] text-yellow-800 dark:text-yellow-400">{ai.message}</div> : null}
      {aiError ? <div className="text-[13px] text-yellow-800 dark:text-yellow-400">Could not check whether adapted captions are available. You can still write each channel&apos;s text yourself.</div> : null}
      <textarea
        className="bg-newBgColorInner min-h-[120px] p-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor placeholder-textItemBlur"
        placeholder={composeWords(ai?.ai).placeholder}
        value={caption}
        onChange={(e) => onCaption(e.target.value)}
      />
      <div className="flex flex-wrap gap-[8px]">
        {media.map((m) => (
          <MediaItem key={m.id} media={m} first={media[0]} count={media.length} channels={channels} onRemove={() => onMedia(media.filter((x) => x.id !== m.id))} />
        ))}
      </div>
      {ai?.filesOff ? <FilesOff text={ai.filesOff} calendar={!guest} /> : null}
      <div className="flex flex-wrap items-center gap-[12px]">
        {ai?.filesOff ? null : (
          <Button
            secondary
            className="border border-textItemBlur"
            onClick={() =>
              showMediaBox((picked) => {
                if (picked && !media.some((m) => m.id === picked.id)) onMedia([...media, { id: picked.id, path: picked.path }]);
              })
            }
          >
            Add a picture or video
          </Button>
        )}
        <Button disabled={!ai?.ai || !caption.trim() || !channels.length || adapting} loading={adapting} onClick={onAdapt}>
          Write a version for each channel
        </Button>
      </div>
    </div>
  );
};
