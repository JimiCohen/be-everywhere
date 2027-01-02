'use client';

import React, { FC, ReactNode } from 'react';
import { clsx } from 'clsx';
import type { PostingScreenProps } from './posting-screens';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * What TikTok asks an app to show before a post (TT-7, content sharing guidelines read 2026-12-25). The texts in
 * quotes there are used word for word, with "video" for "photo/video". Nothing is chosen for the person: no audience, and every switch starts off.
 */

/** As the server passes on TikTok's answer about the account (`TikTokOptions` in tiktok.checks.ts). */
export interface TikTokPostingOptions {
  nickname: string;
  username: string;
  privacyOptions: string[];
  /** the ones that can be used now: only "Only me" until TikTok has audited the app */
  allowedPrivacy: string[];
  audited: boolean;
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxDurationSec: number;
}

const inputClass = 'bg-newBgColorInner h-[42px] px-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor';

const ONLY_ME = 'SELF_ONLY';
const AUDIENCES: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Everyone',
  FOLLOWER_OF_CREATOR: 'Followers',
  MUTUAL_FOLLOW_FRIENDS: 'Friends (followers you follow back)',
  [ONLY_ME]: 'Only me',
};
const NO_KIND = 'You need to indicate if your content promotes yourself, a third party, or both.';
const NOT_PRIVATE = 'Branded content visibility cannot be set to private.';

/** What is still to be chosen before the version can be approved. */
export function tiktokMissing(choices: Record<string, unknown>): string | null {
  if (!choices.privacy_level) return 'Choose who can view this video.';
  if (choices.disclose && !choices.brand_organic_toggle && !choices.brand_content_toggle) return NO_KIND;
  return null;
}

const Switch: FC<{ name: string; checked: boolean; disabled?: boolean; title?: string; onChange: (on: boolean) => void; children: ReactNode }> = ({
  name,
  checked,
  disabled,
  title,
  onChange,
  children,
}) => (
  <label className={clsx('flex items-start gap-[8px]', disabled ? 'opacity-50' : 'cursor-pointer')} title={title}>
    <input type="checkbox" className="mt-[3px]" name={name} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    <span>{children}</span>
  </label>
);

const TikTokLink: FC<{ href: string; children: ReactNode }> = ({ href, children }) => (
  <a className="underline" href={href} target="_blank" rel="noopener noreferrer">
    {children}
  </a>
);

export const TikTokPosting: FC<PostingScreenProps> = ({ options, choices, onChange }) => {
  const o = options as unknown as TikTokPostingOptions;
  const on = (name: string) => choices[name] === true;
  const set = (name: string, value: unknown) => onChange({ ...choices, [name]: value });
  const audience = typeof choices.privacy_level === 'string' ? choices.privacy_level : '';
  const branded = on('disclose') && on('brand_content_toggle');
  const own = on('disclose') && on('brand_organic_toggle');
  // both cannot be true at once, so whichever was chosen first closes the other
  const brandedClosed = !branded && (audience === ONLY_ME || !o.allowedPrivacy.some((p) => p !== ONLY_ME));

  const disclose = (yes: boolean) => {
    const { brand_organic_toggle, brand_content_toggle, ...rest } = choices;
    onChange({ ...rest, disclose: yes });
  };
  const interactions = [
    { name: 'comment', label: 'Allow comments', off: o.commentDisabled },
    { name: 'duet', label: 'Allow Duet', off: o.duetDisabled },
    { name: 'stitch', label: 'Allow Stitch', off: o.stitchDisabled },
  ];

  return (
    <div className="flex flex-col gap-[12px] text-[13px]">
      <div>
        Posting to{' '}
        <span className="font-[600]">
          {o.nickname}
          {o.username ? ` (@${o.username})` : ''}
        </span>
        . This account can post videos of up to {o.maxDurationSec} seconds.
      </div>

      {!o.audited ? (
        <div className="text-yellow-800 dark:text-yellow-400">
          TikTok has not audited {BRAND.name} yet, so it can only post videos that only you can see. Your TikTok account must be set to private when the post goes
          out. To show the video to others later, make your account public in the TikTok app first, then change who can view the video.
        </div>
      ) : null}

      <label className="flex flex-col gap-[6px]">
        Who can view this video
        <select
          name="privacy_level"
          className={inputClass}
          value={audience}
          onChange={(e) => set('privacy_level', e.target.value)}
        >
          <option value="">Choose</option>
          {o.privacyOptions.map((p) => {
            const closed = branded && p === ONLY_ME;
            return (
              <option key={p} value={p} disabled={closed || !o.allowedPrivacy.includes(p)} title={closed ? NOT_PRIVATE : undefined}>
                {AUDIENCES[p] ?? p}
              </option>
            );
          })}
        </select>
      </label>

      <div className="flex flex-col gap-[6px]">
        {interactions.map(({ name, label, off }) => (
          <Switch key={name} name={name} checked={on(name)} disabled={off && !on(name)} onChange={(yes) => set(name, yes)}>
            {label}
            {off ? <span className="block opacity-70">Turned off in the settings of this TikTok account.</span> : null}
          </Switch>
        ))}
        <Switch name="video_made_with_ai" checked={on('video_made_with_ai')} onChange={(yes) => set('video_made_with_ai', yes)}>
          This video was made with AI
        </Switch>
      </div>

      <div className="flex flex-col gap-[6px]">
        <Switch name="disclose" checked={on('disclose')} onChange={disclose}>
          Disclose commercial content
          <span className="block opacity-70">Turn this on if this video promotes yourself, a brand, product or service.</span>
        </Switch>
        {on('disclose') ? (
          <div className="flex flex-col gap-[6px] ps-[22px]">
            <Switch name="brand_organic_toggle" checked={own} onChange={(yes) => set('brand_organic_toggle', yes)}>
              Your brand
              <span className="block opacity-70">You are promoting yourself or your own business. This content will be classified as Brand Organic.</span>
            </Switch>
            <Switch
              name="brand_content_toggle"
              checked={branded}
              disabled={brandedClosed}
              title={brandedClosed ? NOT_PRIVATE : undefined}
              onChange={(yes) => set('brand_content_toggle', yes)}
            >
              Branded content
              <span className="block opacity-70">You are promoting another brand or a third party. This content will be classified as Branded Content.</span>
              {brandedClosed ? <span className="block">{NOT_PRIVATE}</span> : null}
            </Switch>
            {own || branded ? <div>Your video will be labeled as &apos;{branded ? 'Paid partnership' : 'Promotional content'}&apos;</div> : <div className="text-yellow-800 dark:text-yellow-400">{NO_KIND}</div>}
          </div>
        ) : null}
      </div>

      <div className="opacity-70">After it is posted, it may take a few minutes for the content to process and be visible on your profile.</div>
      <div>
        By posting, you agree to TikTok&apos;s{' '}
        {branded ? (
          <>
            <TikTokLink href="https://www.tiktok.com/legal/page/global/bc-policy/en">Branded Content Policy</TikTokLink> and{' '}
          </>
        ) : null}
        <TikTokLink href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en">Music Usage Confirmation</TikTokLink>.
      </div>
    </div>
  );
};
