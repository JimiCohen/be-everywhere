'use client';

import React, { FC, useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useMediaDirectory } from '@gitroom/react/helpers/use.media.directory';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { showMediaBox } from '@gitroom/frontend/components/media/media.component';
import { composeWords, type ScheduleChannelItem } from './schedule';

export interface MasterMedia {
  id: string;
  path: string;
}

interface RenditionRow {
  platform: string;
  format: string;
  status: string;
  progress: number;
  publicUrl: string | null;
  issues: { message: string }[] | null;
}

export const useComposeStatus = () => {
  const fetch = useFetch();
  return useSWR<{ ai: boolean; message: string }>('/postonce/compose/status', async (url: string) => {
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

const isVideo = (path: string) => /\.(mp4|mov|m4v|webm)$/i.test(path);

/** One picked file and its per-platform versions (Phase 3 renditions). */
const MediaItem: FC<{ media: MasterMedia; channels: ScheduleChannelItem[]; onRemove: () => void }> = ({ media, channels, onRemove }) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const directory = useMediaDirectory();
  const [building, setBuilding] = useState(false);
  const renditions = useRenditions(media.id, building);
  const format = isVideo(media.path) ? 'video' : 'image';
  const running = building || (renditions.data?.some((r) => r.status === 'pending' || r.status === 'running') ?? false);

  const build = useCallback(async () => {
    setBuilding(true);
    const res = await fetch(`/postonce/media/${media.id}/renditions`, {
      method: 'POST',
      body: JSON.stringify({ targets: channels.map((c) => ({ platform: c.platform, format })) }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      toaster.show(body?.message || 'The versions could not be started. Try again in a minute.', 'warning');
      setBuilding(false);
      return;
    }
    await renditions.mutate();
  }, [fetch, media.id, channels, format, toaster, renditions]);

  // keep polling until every channel's version has finished one way or the other
  const settled = channels.every((c) =>
    renditions.data?.some((r) => r.platform === c.platform && r.format === format && ['completed', 'failed', 'paused', 'cancelled'].includes(r.status))
  );
  useEffect(() => {
    if (building && settled) setBuilding(false);
  }, [building, settled]);

  return (
    <div className="flex flex-col gap-[6px] border border-newTableBorder rounded-[8px] p-[10px] w-[220px]">
      {format === 'video' ? (
        <video className="w-full h-[120px] object-cover rounded-[6px]" src={directory.set(media.path)} muted />
      ) : (
        <img className="w-full h-[120px] object-cover rounded-[6px]" src={directory.set(media.path)} alt="" />
      )}
      {channels.map((c) => {
        const r = renditions.data?.find((x) => x.platform === c.platform && x.format === format);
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
      <div className="flex gap-[6px]">
        <Button secondary className="!h-[32px] text-[12px]" disabled={!channels.length || running} loading={running} onClick={build}>
          Make versions
        </Button>
        <Button secondary className="!h-[32px] text-[12px]" onClick={onRemove}>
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
  ai: { ai: boolean; message: string } | undefined;
  aiError: boolean;
  adapting: boolean;
  onAdapt: () => void;
}> = ({ caption, onCaption, media, onMedia, channels, ai, aiError, adapting, onAdapt }) => (
  <div className="flex flex-col gap-[8px] bg-newBgColorInner border border-newTableBorder rounded-[8px] p-[16px]">
    <div className="text-[15px] font-[600]">Your post</div>
    {ai && !ai.ai ? <div className="text-[13px] text-yellow-400">{ai.message}</div> : null}
    {aiError ? <div className="text-[13px] text-yellow-400">Could not check whether adapted captions are available. You can still write each channel&apos;s text yourself.</div> : null}
    <textarea
      className="bg-newBgColorInner min-h-[120px] p-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor placeholder-textItemBlur"
      placeholder={composeWords(ai?.ai).placeholder}
      value={caption}
      onChange={(e) => onCaption(e.target.value)}
    />
    <div className="flex flex-wrap gap-[8px]">
      {media.map((m) => (
        <MediaItem key={m.id} media={m} channels={channels} onRemove={() => onMedia(media.filter((x) => x.id !== m.id))} />
      ))}
    </div>
    <div className="flex flex-wrap items-center gap-[12px]">
      <Button
        secondary
        onClick={() =>
          showMediaBox((picked) => {
            if (picked && !media.some((m) => m.id === picked.id)) onMedia([...media, { id: picked.id, path: picked.path }]);
          })
        }
      >
        Add a picture or video
      </Button>
      <Button disabled={!ai?.ai || !caption.trim() || !channels.length || adapting} loading={adapting} onClick={onAdapt}>
        Write a version for each channel
      </Button>
    </div>
  </div>
);
