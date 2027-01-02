'use client';

import React, { FC, useCallback, useState } from 'react';
import useSWR, { type SWRResponse } from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { buildRequest, draftsOf, formatUsd, openFirst, totalUsd, type SavedDraft, type SchedulePlan } from './schedule';

export const useDrafts = () => {
  const fetch = useFetch();
  return useSWR<SavedDraft[]>('/postonce/drafts', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load drafts');
    return res.json();
  });
};

/** The body for check and schedule of a draft as it is saved; with a plan, approved as that check showed it (AR-5.3). */
const requestOf = (draft: SavedDraft, plan?: SchedulePlan) => {
  const versions = Object.fromEntries(
    Object.entries(draftsOf(draft)).map(([id, d]) => [id, { ...d, approvedHash: plan?.variants.find((v) => v.integrationId === id)?.contentHash ?? null }])
  );
  return buildRequest(versions, draft.localTime, draft.timeZone, { masterCaption: draft.masterCaption, mediaIds: draft.media.map((m) => m.id), draftId: draft.id, draftSeen: draft.savedAt });
};

const DraftRow: FC<{
  draft: SavedDraft;
  plan: SchedulePlan | undefined;
  chosen: boolean;
  open: boolean;
  busy: boolean;
  onChoose: (chosen: boolean) => void;
  onOpen: () => void;
  onDelete: () => void;
}> = ({ draft, plan, chosen, open, busy, onChoose, onOpen, onDelete }) => {
  const first = openFirst(draft, plan);
  const problems = plan ? [...plan.problems, ...plan.variants.flatMap((v) => v.issues.filter((i) => i.severity === 'block' && i.ruleId !== 'AR-5.3').map((i) => `${v.channelName}: ${i.message}`))] : [];
  const notes = plan?.variants.flatMap((v) => v.issues.filter((i) => i.severity === 'warn').map((i) => `${v.channelName}: ${i.message}`)) ?? [];
  const texts = [...new Set(draft.variants.map((v) => v.caption))];
  return (
    <div className="flex items-start gap-[10px] border-b border-newTableBorder py-[10px]">
      <input
        type="checkbox"
        className="mt-[4px] w-[18px] h-[18px] shrink-0"
        aria-label={`Choose the draft for ${draft.localTime.replace('T', ' ')}`}
        checked={chosen}
        disabled={busy || open || (!!first && !plan)}
        onChange={(e) => onChoose(e.target.checked)}
      />
      <div className="flex flex-col gap-[4px] min-w-0 flex-1">
        <div className="flex flex-wrap justify-between gap-x-[10px] text-[14px]">
          <div className="font-[600]">{draft.variants.map((v) => `${v.platformName} · ${v.name}`).join(', ') || 'No channel yet'}</div>
          <div className="opacity-80">
            Draft · {draft.localTime.replace('T', ' ')} ({draft.timeZone})
          </div>
        </div>
        {/* the whole text, because it is approved from here; each version on its own when they differ */}
        {texts.length > 1 ? (
          draft.variants.map((v) => (
            <div key={v.integrationId} className="text-[13px] opacity-80 whitespace-pre-wrap break-words">
              <span className="font-[600]">{v.platformName}:</span> {v.caption || 'No text yet.'}
            </div>
          ))
        ) : (
          <div className="text-[13px] opacity-80 whitespace-pre-wrap break-words">{texts[0] || draft.masterCaption || 'No text yet.'}</div>
        )}
        {problems.map((p, n) => (
          <div key={n} className="text-[13px] text-red-700 dark:text-red-400">
            {p}
          </div>
        ))}
        {notes.map((p, n) => (
          <div key={n} className="text-[13px] opacity-80">
            {p}
          </div>
        ))}
        {first ? <div className="text-[13px] text-yellow-800 dark:text-yellow-400">{first}</div> : null}
        {plan?.ok && !first ? <div className="text-[13px] text-green-800 dark:text-green-400">Checked and ready. {formatUsd(totalUsd(plan))}.</div> : null}
        <div className="flex gap-[16px]">
          {open ? (
            <span className="text-[13px] opacity-80 py-[4px]">Open in the editor above</span>
          ) : (
            <>
              <button type="button" disabled={busy} className="text-[13px] underline py-[4px] disabled:opacity-50" onClick={onOpen}>
                Open
              </button>
              <button type="button" disabled={busy} className="text-[13px] underline py-[4px] disabled:opacity-50" onClick={onDelete}>
                Delete
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

/** Saved posts that are not scheduled, with a way to check, approve and schedule several at once (D-226). */
export const Drafts: FC<{ drafts: SWRResponse<SavedDraft[]>; openId: string | null; onOpen: (draft: SavedDraft) => void; onScheduled: () => Promise<unknown> }> = ({
  drafts,
  openId,
  onOpen,
  onScheduled,
}) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const [chosen, setChosen] = useState<string[]>([]);
  /** the last check of a draft, and the draft it saw: a draft that was saved again needs a new one */
  const [checked, setChecked] = useState<Record<string, { draft: SavedDraft; plan: SchedulePlan }>>({});
  const [busy, setBusy] = useState<'check' | 'schedule' | null>(null);
  const [done, setDone] = useState(0);

  const list = drafts.data ?? [];
  const planOf = (d: SavedDraft) => {
    const seen = checked[d.id];
    return seen && JSON.stringify(seen.draft) === JSON.stringify(d) ? seen.plan : undefined;
  };
  const picked = list.filter((d) => chosen.includes(d.id) && d.id !== openId);
  const choosable = list.filter((d) => d.id !== openId && !openFirst(d, undefined));
  const ready = picked.filter((d) => planOf(d)?.ok && !openFirst(d, planOf(d)));

  const check = useCallback(async () => {
    setBusy('check');
    setDone(0);
    try {
      for (const draft of picked) {
        const res = await fetch('/postonce/schedule/check', { method: 'POST', body: JSON.stringify(requestOf(draft)) });
        if (!res.ok) {
          toaster.show('The check did not work for every draft. Try again.', 'warning');
          return;
        }
        const plan: SchedulePlan = await res.json();
        setChecked((c) => ({ ...c, [draft.id]: { draft, plan } }));
        setDone((n) => n + 1);
      }
    } finally {
      setBusy(null);
    }
  }, [fetch, toaster, picked]);

  const schedule = useCallback(async () => {
    setBusy('schedule');
    setDone(0);
    let scheduled = 0;
    try {
      for (const draft of ready) {
        const res = await fetch('/postonce/schedule', { method: 'POST', body: JSON.stringify(requestOf(draft, planOf(draft))) });
        const body = await res.json().catch(() => null);
        if (res.ok) scheduled++;
        else if (body?.plan) setChecked((c) => ({ ...c, [draft.id]: { draft, plan: body.plan } }));
        setDone((n) => n + 1);
      }
      const left = ready.length - scheduled;
      toaster.show(`${scheduled} scheduled.${left ? ` ${left} not scheduled. Check your drafts again to see why.` : ''}`, left ? 'warning' : 'success');
    } finally {
      setBusy(null);
      setChosen([]);
      await Promise.all([drafts.mutate(), onScheduled()]);
    }
  }, [fetch, toaster, ready, checked, drafts, onScheduled]);

  const remove = useCallback(
    async (draft: SavedDraft) => {
      if (!(await deleteDialog('This draft will be deleted. This cannot be undone.', 'Yes, delete it', undefined, 'No, keep it', true))) return;
      const res = await fetch(`/postonce/drafts/${draft.id}`, { method: 'DELETE' });
      toaster.show(res.ok ? 'Draft deleted.' : 'This draft was already scheduled or deleted.', res.ok ? 'success' : 'warning');
      await drafts.mutate();
    },
    [fetch, toaster, drafts]
  );

  return (
    <div className="flex flex-col gap-[8px]">
      <div className="text-[16px] font-[600]">Your drafts{list.length ? ` (${list.length})` : ''}</div>
      {drafts.isLoading ? (
        <LoadingComponent />
      ) : drafts.error ? (
        <div className="text-red-700 dark:text-red-400">Could not load your drafts. Refresh the page to try again.</div>
      ) : !list.length ? (
        <div className="opacity-70 text-[13px]">No drafts. A draft is never sent until you schedule it.</div>
      ) : (
        <>
          <div className="text-[13px] opacity-80">None of these is scheduled. Choose the ones you want, check them, read them, then schedule them together.</div>
          <div className="flex flex-wrap items-center gap-[10px]">
            {choosable.length > 1 ? (
              <Button
                secondary
                className="border border-textItemBlur !h-[36px] text-[13px]"
                disabled={!!busy}
                onClick={() => setChosen(picked.length === choosable.length ? [] : choosable.map((d) => d.id))}
              >
                {picked.length === choosable.length ? 'Choose none' : 'Choose all'}
              </Button>
            ) : null}
            <Button secondary className="border border-textItemBlur !h-[36px] text-[13px]" disabled={!picked.length || !!busy} loading={busy === 'check'} onClick={check}>
              Check the chosen ones{picked.length ? ` (${picked.length})` : ''}
            </Button>
            <Button className="!h-[36px] text-[13px]" disabled={!ready.length || !!busy} loading={busy === 'schedule'} onClick={schedule}>
              I read {ready.length === 1 ? 'it' : 'them'}. Schedule {ready.length || ''}
            </Button>
            {busy ? <span className="text-[13px] opacity-80">{done} done</span> : null}
          </div>
          <div className="flex flex-col">
            {list.map((d) => (
              <DraftRow
                key={d.id}
                draft={d}
                plan={planOf(d)}
                chosen={chosen.includes(d.id) && d.id !== openId}
                open={d.id === openId}
                busy={!!busy}
                onChoose={(yes) => setChosen((c) => (yes ? [...c, d.id] : c.filter((id) => id !== d.id)))}
                onOpen={() => onOpen(d)}
                onDelete={() => remove(d)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
};
