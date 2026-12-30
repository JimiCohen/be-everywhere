'use client';

import React, { FC } from 'react';
import type { PostingScreenProps } from './posting-screens';

/** As the server passes on YouTube's answer about the account (`options` in youtube.checks.ts). */
export interface YouTubePostingOptions {
  channel: string;
}

const inputClass = 'bg-newBgColorInner h-[42px] px-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor placeholder-textItemBlur';

/** What is still to be chosen before the version can be approved. Nothing is chosen for the person. */
export function youtubeMissing(choices: Record<string, unknown>): string | null {
  if (typeof choices.title !== 'string' || !choices.title.trim()) return 'Write a title for the video.';
  if (!choices.type) return 'Choose who can see this video.';
  if (!choices.selfDeclaredMadeForKids) return 'Say whether this video is made for kids.';
  return null;
}

export const YouTubePosting: FC<PostingScreenProps> = ({ options, choices, onChange }) => {
  const o = options as unknown as YouTubePostingOptions;
  const text = (name: string) => (typeof choices[name] === 'string' ? (choices[name] as string) : '');
  const set = (name: string, value: unknown) => onChange({ ...choices, [name]: value });
  return (
    <div className="flex flex-col gap-[12px] text-[13px]">
      <div>
        Posting to <span className="font-[600]">{o.channel}</span>. The text of this version becomes the description.
      </div>
      <label className="flex flex-col gap-[6px]">
        Title
        <input className={inputClass} name="title" autoComplete="off" value={text('title')} onChange={(e) => set('title', e.target.value)} />
      </label>
      <label className="flex flex-col gap-[6px]">
        Who can see this video
        <select className={inputClass} name="type" value={text('type')} onChange={(e) => set('type', e.target.value)}>
          <option value="">Choose</option>
          <option value="public">Everyone</option>
          <option value="unlisted">Anyone with the link</option>
          <option value="private">Only you, and people you invite on YouTube</option>
        </select>
      </label>
      <label className="flex flex-col gap-[6px]">
        Is this video made for kids?
        <select className={inputClass} name="selfDeclaredMadeForKids" value={text('selfDeclaredMadeForKids')} onChange={(e) => set('selfDeclaredMadeForKids', e.target.value)}>
          <option value="">Choose</option>
          <option value="no">No, it is not made for kids</option>
          <option value="yes">Yes, it is made for kids</option>
        </select>
      </label>
      <label className="flex items-start gap-[8px] cursor-pointer">
        <input type="checkbox" className="mt-[3px]" name="made_with_ai" checked={choices.made_with_ai === true} onChange={(e) => set('made_with_ai', e.target.checked)} />
        <span>It looks real but was made or changed with AI</span>
      </label>
      <div className="opacity-70">
        YouTube may tell your subscribers about a new video. The thumbnail, playlists and music from YouTube&apos;s library are set in YouTube Studio, once the video is there.
      </div>
      <div className="opacity-70">
        By posting, you confirm that the video follows YouTube&apos;s{' '}
        <a className="underline" href="https://www.youtube.com/howyoutubeworks/policies/community-guidelines/" target="_blank" rel="noopener noreferrer">
          Community Guidelines
        </a>{' '}
        and{' '}
        <a className="underline" href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">
          Terms of Service
        </a>
        .
      </div>
    </div>
  );
};
