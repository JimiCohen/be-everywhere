'use client';

import React, { FC } from 'react';
import type { PostingScreenProps } from './posting-screens';
import { collaboratorNames, collaboratorProblem } from '@gitroom/nestjs-libraries/postonce/composer/collaborators';

/** As the server passes on Instagram's answer about the account (`options` in instagram.checks.ts). */
export interface InstagramPostingOptions {
  username: string;
  /** how many people Instagram lets one post invite, from the profile */
  maxCollaborators: number;
  /** posts through apps in the last 24 hours, and how many are allowed; null when Instagram did not say */
  used: number | null;
  limit: number | null;
}

export const InstagramPosting: FC<PostingScreenProps> = ({ options, choices, onChange }) => {
  const o = options as unknown as InstagramPostingOptions;
  const typed = typeof choices.collaborators === 'string' ? choices.collaborators : '';
  const names = collaboratorNames(typed);
  const problem = names.map((name) => collaboratorProblem(name, o.username)).find(Boolean);
  return (
    <div className="flex flex-col gap-[10px] text-[13px]">
      <div>
        Posting to <span className="font-[600]">@{o.username}</span>.
        {o.used !== null && o.limit !== null ? ` Posts through apps in the last 24 hours: ${o.used} of ${o.limit}.` : ''}
      </div>
      <label className="flex flex-col gap-[6px]">
        Collaborators (optional)
        <input
          className="bg-newBgColorInner h-[42px] px-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor placeholder-textItemBlur"
          name="collaborators"
          placeholder="@name, @another"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(e) => onChange({ ...choices, collaborators: e.target.value })}
        />
      </label>
      {names.length > o.maxCollaborators ? (
        <div className="text-red-700 dark:text-red-400">
          Instagram takes at most {o.maxCollaborators} on a post. You named {names.length}.
        </div>
      ) : problem ? (
        <div className="text-red-700 dark:text-red-400">{problem}</div>
      ) : names.length ? (
        <div>Will be invited: {names.map((name) => `@${name}`).join(', ')}</div>
      ) : null}
      <div className="opacity-70">
        Up to {o.maxCollaborators} Instagram usernames, with or without @. Each account must be public. Each person gets an invitation from Instagram, and the post
        shows on their profile only after they accept. If Instagram does not accept one of the names, nothing is posted and we tell you.
      </div>
    </div>
  );
};
