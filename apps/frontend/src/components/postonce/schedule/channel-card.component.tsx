'use client';

import React, { FC } from 'react';
import { clsx } from 'clsx';
import { Button } from '@gitroom/react/form/button';
import {
  approvedNow,
  foldPreview,
  formatUsd,
  variantStatusLabel,
  withCaption,
  withSettings,
  type Draft,
  type PlannedVariant,
  type ScheduleChannelItem,
} from './schedule';
import { PostingPanel } from './posting-panel.component';
import { missingChoice } from './posting-screens';

/** How the post reads on the platform: the text up to the fold, then the rest behind "more", and the platform's media version. */
const NativePreview: FC<{ channel: ScheduleChannelItem; draft: Draft; planned: PlannedVariant | undefined }> = ({ channel, draft, planned }) => {
  const { visible, hidden } = foldPreview(draft.caption, channel.fold);
  const media = planned?.media ?? draft.generated?.media ?? [];
  const known = channel.fold.chars !== null || channel.fold.lines !== null;
  return (
    <div className="flex flex-col gap-[8px] border border-newTableBorder rounded-[8px] p-[12px] bg-newBgColor">
      <div className="flex items-center gap-[8px] text-[13px] font-[600]">
        {channel.picture ? <img src={channel.picture} alt="" className="w-[24px] h-[24px] rounded-full" /> : null}
        {channel.name}
      </div>
      <div className="text-[14px] whitespace-pre-wrap break-words">
        {visible || <span className="opacity-70">No text yet.</span>}
        {hidden ? (
          <>
            <span className="opacity-60"> ... more</span>
            <div className="border-t border-dashed border-newTableBorder mt-[6px] pt-[6px] opacity-50">{hidden}</div>
          </>
        ) : null}
      </div>
      {media.map((m) =>
        m.kind === 'video' ? (
          <video key={m.mediaId} className="max-h-[260px] rounded-[6px]" src={m.url} controls muted />
        ) : (
          <img key={m.mediaId} className="max-h-[260px] object-contain rounded-[6px]" src={m.url} alt="" />
        )
      )}
      <div className="text-[11px] opacity-70">
        {known ? `The line marks where ${channel.platformName} folds the post.` : `The whole text is shown. We do not know of a place where ${channel.platformName} folds it.`}
      </div>
    </div>
  );
};

export const ChannelCard: FC<{
  channel: ScheduleChannelItem;
  draft: Draft;
  planned: PlannedVariant | undefined;
  ai: boolean;
  adapting: boolean;
  onChange: (draft: Draft) => void;
  onRegenerate: () => void;
}> = ({ channel, draft, planned, ai, adapting, onChange, onRegenerate }) => {
  const asked = planned?.issues.filter((i) => i.severity === 'confirm') ?? [];
  const toggle = (ruleId: string, yes: boolean) =>
    onChange({ ...draft, confirmations: yes ? [...new Set([...draft.confirmations, ruleId])] : draft.confirmations.filter((c) => c !== ruleId) });
  const g = draft.generated;
  const approved = approvedNow(draft, planned);
  // AR-5.3 issues are about the approval, shown by the Approve button itself
  const shown = planned?.issues.filter((i) => i.severity !== 'confirm' && i.ruleId !== 'AR-5.3') ?? [];
  const missing = missingChoice(channel.platform, draft.settings);
  const canApprove =
    !!planned && !missing && !shown.some((i) => i.severity === 'block') && !planned.unconfirmed.length && (!!draft.caption.trim() || !!planned.media.length);

  return (
    <div className="flex flex-col gap-[10px] bg-newBgColorInner border border-newTableBorder rounded-[8px] p-[16px]">
      <div className="flex flex-wrap items-center justify-between gap-[10px]">
        <div className="text-[15px] font-[600]">
          {channel.platformName} · {channel.name}
        </div>
        <div className="flex items-center gap-[10px] text-[13px]">
          {g ? (
            <span className={clsx(g.status === 'ready' ? 'text-green-800 dark:text-green-400' : g.status === 'needs_confirmation' ? 'text-yellow-800 dark:text-yellow-400' : 'text-red-700 dark:text-red-400')}>
              {variantStatusLabel(g.status)}
            </span>
          ) : null}
          {planned ? <span className="opacity-80">{formatUsd(planned.costUsd)}</span> : null}
        </div>
      </div>

      <div className="grid gap-[12px] md:grid-cols-2">
        <textarea
          className="bg-newBgColorInner min-h-[160px] p-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor placeholder-textItemBlur"
          placeholder={`What to post on ${channel.platformName}`}
          value={draft.caption}
          onChange={(e) => onChange(withCaption(draft, e.target.value))}
        />
        <NativePreview channel={channel} draft={draft} planned={planned} />
      </div>

      {g?.explanation.length ? (
        <div className="flex flex-col gap-[2px] text-[13px] opacity-80">
          <div className="font-[600]">Why it reads this way</div>
          {g.explanation.map((line, n) => (
            <div key={n}>{line}</div>
          ))}
        </div>
      ) : null}

      {g?.fidelity?.unchecked ? <div className="text-[13px] text-red-700 dark:text-red-400">The check against your post could not run, so this version is not trusted. Write it again.</div> : null}
      {g?.fidelity?.findings.map((f, n) => (
        <div key={n} className="text-[13px] text-red-700 dark:text-red-400">
          Not in your post ({f.kind}): {f.text}
        </div>
      ))}
      {g && !planned
        ? g.issues.map((i, n) => (
            <div key={`g-${n}`} className={clsx('text-[13px]', i.severity === 'block' ? 'text-red-700 dark:text-red-400' : 'opacity-70')}>
              {i.ruleId}: {i.message}
            </div>
          ))
        : null}

      {shown.map((i, n) => (
        <div key={`${i.ruleId}-${n}`} className={clsx('text-[13px]', i.severity === 'block' ? 'text-red-700 dark:text-red-400' : 'opacity-70')}>
          {i.ruleId}: {i.message}
        </div>
      ))}
      {asked.map((i) => (
        <label key={i.ruleId} className="flex items-start gap-[8px] text-[13px] cursor-pointer">
          <input type="checkbox" checked={draft.confirmations.includes(i.ruleId)} onChange={(e) => toggle(i.ruleId, e.target.checked)} />
          <span>
            Yes, I approve this. {i.ruleId}: {i.message}
          </span>
        </label>
      ))}

      <div className="flex flex-wrap items-center gap-[10px]">
        <label className="flex items-center gap-[6px] text-[13px] cursor-pointer">
          <input type="checkbox" checked={draft.locked} onChange={(e) => onChange({ ...draft, locked: e.target.checked })} />
          Lock this version
        </label>
        <Button secondary className="border border-textItemBlur !h-[34px] text-[13px]" disabled={!ai || draft.locked || adapting} loading={adapting} onClick={onRegenerate}>
          Write it again
        </Button>
      </div>

      {channel.posting ? <PostingPanel channel={channel} choices={draft.settings ?? {}} onChange={(settings) => onChange(withSettings(draft, settings))} /> : null}

      <div className="flex flex-wrap items-center gap-[10px]">
        {approved ? (
          <span className="text-[13px] text-green-800 dark:text-green-400">Approved</span>
        ) : (
          <span title={missing ?? undefined}>
            <Button
              secondary
              className="border border-textItemBlur !h-[34px] text-[13px]"
              disabled={!canApprove}
              onClick={() => planned && onChange({ ...draft, approvedHash: planned.contentHash })}
            >
              Approve this version
            </Button>
          </span>
        )}
        {missing ? (
          <span className="text-[12px] opacity-60">{missing}</span>
        ) : !planned && (draft.caption.trim() || channel.posting) ? (
          <span className="text-[12px] opacity-60">Press Check to see the checks, then approve.</span>
        ) : null}
      </div>
    </div>
  );
};
