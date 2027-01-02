'use client';

import React, { FC, useCallback, useRef, useState } from 'react';
import useSWR from 'swr';
import { clsx } from 'clsx';
import Link from 'next/link';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import {
  adaptRequest,
  approvedNow,
  browserTimeZone,
  buildRequest,
  canCancel,
  cancelConfirm,
  composeWords,
  defaultLocalTime,
  draftRequest,
  draftsOf,
  emptyDraft,
  formatUsd,
  openedNote,
  rowNote,
  stateLabel,
  textOnlyNote,
  totalUsd,
  withCaption,
  type ComposedVariant,
  type Draft,
  type PostContent,
  type SavedDraft,
  type ScheduleChannelItem,
  type ScheduledItem,
  type SchedulePlan,
} from './schedule';
import { OwnPosts } from './own-posts.component';
import { Collaborators } from './collaborators.component';
import { Drafts, useDrafts } from './drafts.component';
import { TableImport } from './table-import.component';
import { ChannelCard } from './channel-card.component';
import { useScheduledPosts } from './calendar-state.component';
import { missingChoice } from './posting-screens';
import { ChannelChoice } from './channel-choice.component';
import { MasterPost, useComposeStatus, type MasterMedia } from './master-post.component';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export const useScheduleChannels = () => {
  const fetch = useFetch();
  return useSWR<ScheduleChannelItem[]>('/postonce/schedule/channels', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load channels');
    return res.json();
  });
};

const useMonthCost = () => {
  const fetch = useFetch();
  return useSWR<{ totalUsd: number }>('/postonce/schedule/cost', async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load cost');
    return res.json();
  });
};

const inputClass = 'bg-newBgColorInner h-[42px] px-[16px] outline-none border-newTableBorder border rounded-[8px] text-textColor';

/** What is open in the editor: a post that waits, or a saved draft (D-226). */
type Opened = { kind: 'post' | 'draft'; id: string; title: string; note: string | null; savedAt?: string };

const ScheduledRow: FC<{ item: ScheduledItem; onChanged: () => Promise<unknown>; onChange: (item: ScheduledItem) => void }> = ({ item, onChanged, onChange }) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const [cancelling, setCancelling] = useState(false);
  const cancel = useCallback(async () => {
    const ask = cancelConfirm(item);
    if (!(await deleteDialog(ask.message, ask.yes, undefined, ask.no, true))) return;
    setCancelling(true);
    try {
      const res = await fetch(`/postonce/schedule/${item.id}/cancel`, { method: 'POST' });
      if (res.ok) toaster.show(`Cancelled. ${BRAND.name} will not send this post.`, 'success');
      else toaster.show('That did not work. The post may already be going out; the list is up to date now.', 'warning');
    } finally {
      setCancelling(false);
      await onChanged();
    }
  }, [fetch, toaster, item, onChanged]);
  const note = rowNote(item);
  return (
    <div className="flex flex-col gap-[4px] border-b border-newTableBorder py-[10px]">
      <div className="flex flex-wrap items-center justify-between gap-[10px] text-[14px]">
        <div className="font-[600]">
          {item.platformName} · {item.account.name}
        </div>
        <div className="opacity-80">
          {stateLabel(item.state)}
          {item.localTime ? ` · ${item.localTime.replace('T', ' ')} (${item.timeZone})` : ''}
          {item.costUsd ? ` · ${formatUsd(item.costUsd)}` : ''}
        </div>
      </div>
      <div className="text-[13px] opacity-70 line-clamp-2 whitespace-pre-wrap">{item.caption}</div>
      <Collaborators item={item} />
      {note ? <div className="text-[13px]">{note.text}</div> : null}
      {note?.link ? (
        <Link className="text-[13px] underline self-start" href={note.link.href}>
          {note.link.label}
        </Link>
      ) : null}
      {item.permalink ? (
        <a className="text-[13px] underline self-start" href={item.permalink} target="_blank" rel="noopener noreferrer">
          Open the post
        </a>
      ) : null}
      {canCancel(item) ? (
        <div className="flex gap-[16px]">
          {item.canChange ? (
            <button type="button" disabled={cancelling} className="text-[13px] underline py-[4px] disabled:opacity-50" onClick={() => onChange(item)}>
              Change this post
            </button>
          ) : null}
          <button type="button" disabled={cancelling} className="text-[13px] underline py-[4px] disabled:opacity-50" onClick={cancel}>
            Cancel this post
          </button>
        </div>
      ) : null}
    </div>
  );
};

export const ScheduleComponent: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const channels = useScheduleChannels();
  const scheduled = useScheduledPosts();
  const month = useMonthCost();
  const status = useComposeStatus();
  const [timeZone, setTimeZone] = useState(browserTimeZone);
  const [localTime, setLocalTime] = useState(() => defaultLocalTime(new Date(), browserTimeZone()));
  const [master, setMaster] = useState('');
  const [media, setMedia] = useState<MasterMedia[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [plan, setPlan] = useState<SchedulePlan | null>(null);
  const [busy, setBusy] = useState<'check' | 'schedule' | 'draft' | null>(null);
  const [adapting, setAdapting] = useState<string | null>(null);
  const saved = useDrafts();
  const [opened, setOpened] = useState<Opened | null>(null);
  const top = useRef<HTMLDivElement>(null);

  // a change to what posts makes the last check stale, so Schedule waits for a new one; locking or approving does not
  const update = useCallback(
    (id: string, next: Draft) => {
      const prev = drafts[id];
      if (
        !prev ||
        prev.caption !== next.caption ||
        prev.selected !== next.selected ||
        prev.settings !== next.settings ||
        prev.confirmations.join() !== next.confirmations.join()
      )
        setPlan(null);
      setDrafts((d) => ({ ...d, [id]: next }));
    },
    [drafts]
  );

  const adapt = useCallback(
    async (only?: string) => {
      setAdapting(only ?? 'all');
      try {
        const res = await fetch('/postonce/compose/adapt', {
          method: 'POST',
          body: JSON.stringify(adaptRequest(drafts, master, media.map((m) => m.id), only)),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          toaster.show(body?.message || 'The versions could not be written. Try again.', 'warning');
          return;
        }
        setDrafts((d) => {
          const next = { ...d };
          for (const v of body.variants as ComposedVariant[]) {
            const cur = next[v.integrationId];
            if (!cur) continue;
            // a version the engine could not write keeps whatever the owner already has
            next[v.integrationId] = { ...withCaption(cur, v.caption || cur.caption), generated: v };
          }
          return next;
        });
        setPlan(null);
      } finally {
        setAdapting(null);
      }
    },
    [fetch, drafts, master, media, toaster]
  );

  const clear = useCallback(() => {
    setDrafts({});
    setMaster('');
    setMedia([]);
    setPlan(null);
    setOpened(null);
  }, []);

  /** Puts a post into the editor; asks first when something is written there. */
  const load = useCallback(
    async (next: Opened, versions: Record<string, Draft>, at: { localTime: string | null; timeZone: string | null }, text: string, files: MasterMedia[]) => {
      const written = !!master.trim() || !!media.length || Object.values(drafts).some((d) => d.selected && d.caption.trim());
      if (written && !(await deleteDialog('What is in the editor now will be replaced. Save it as a draft first if you want to keep it.', 'Yes, replace it', undefined, 'No, go back'))) return;
      setDrafts(versions);
      setMaster(text);
      setMedia(files);
      if (at.timeZone) setTimeZone(at.timeZone);
      if (at.localTime) setLocalTime(at.localTime);
      setPlan(null);
      setOpened(next);
      top.current?.scrollIntoView({ behavior: 'smooth' });
    },
    [master, media, drafts]
  );

  const openPost = useCallback(
    async (item: ScheduledItem) => {
      const res = await fetch(`/postonce/schedule/${item.id}/content`);
      if (!res.ok) {
        toaster.show('This post can no longer be changed. The list is up to date now.', 'warning');
        await scheduled.mutate();
        return;
      }
      const post: PostContent = await res.json();
      await load(
        { kind: 'post', id: item.id, title: `${item.platformName} · ${item.account.name}`, note: post.incomplete ? 'Some files or choices of this post are not on file any more. Add them again before you save.' : null },
        { [post.integrationId]: { ...emptyDraft(), selected: true, caption: post.caption, locked: post.locked, ...(post.settings ? { settings: post.settings } : {}) } },
        post,
        '',
        post.media
      );
    },
    [fetch, toaster, scheduled, load]
  );

  const openDraft = useCallback(
    (draft: SavedDraft) => load({ kind: 'draft', id: draft.id, title: 'Your draft', note: openedNote(draft), savedAt: draft.savedAt }, draftsOf(draft), draft, draft.masterCaption, draft.media),
    [load]
  );

  const saveDraft = useCallback(async () => {
    setBusy('draft');
    try {
      const id = opened?.kind === 'draft' ? opened.id : null;
      const res = await fetch(id ? `/postonce/drafts/${id}` : '/postonce/drafts', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(draftRequest(drafts, localTime, timeZone, { masterCaption: master, mediaIds: media.map((m) => m.id), ...(id ? { seen: opened?.savedAt } : {}) })),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 409) {
        // what is written here stays, as a draft of its own
        setOpened(null);
        toaster.show(`${body?.message ?? ''} What you wrote is still here. Save it again to keep it as a new draft.`.trim(), 'warning');
        return;
      }
      if (!res.ok) {
        toaster.show(body?.message && typeof body.message === 'string' ? body.message : 'The draft was not saved. Check the time and the text, then try again.', 'warning');
        return;
      }
      toaster.show('Saved as a draft. It is not scheduled.', 'success');
      clear();
    } finally {
      setBusy(null);
      await saved.mutate();
    }
  }, [fetch, opened, drafts, localTime, timeZone, master, media, toaster, clear, saved]);

  const changing = opened?.kind === 'post' ? opened : null;

  const send = useCallback(
    async (action: 'check' | 'schedule') => {
      if (action === 'schedule') {
        // nothing that was written goes away without a word
        const left = opened?.kind === 'draft' ? Object.values(drafts).filter((d) => !d.selected && d.caption.trim()).length : 0;
        if (left && !(await deleteDialog(`This draft has text for ${left === 1 ? 'a channel' : `${left} channels`} you did not choose. Scheduling removes the draft, and that text with it.`, 'Yes, schedule without it', undefined, 'No, go back'))) return;
        if (changing?.note && !(await deleteDialog('Some files or choices of this post were missing when you opened it. If you did not add them again, it goes out without them.', 'Yes, save the change', undefined, 'No, go back'))) return;
      }
      setBusy(action);
      try {
        const url = action === 'check' ? '/postonce/schedule/check' : changing ? `/postonce/schedule/${changing.id}/change` : '/postonce/schedule';
        const res = await fetch(url, {
          method: 'POST',
          body: JSON.stringify(buildRequest(drafts, localTime, timeZone, { masterCaption: master, mediaIds: media.map((m) => m.id), ...(opened?.kind === 'draft' ? { draftId: opened.id, draftSeen: opened.savedAt } : {}) })),
        });
        const body = await res.json().catch(() => null);
        if (action === 'check' && res.ok) {
          setPlan(body);
        } else if (action === 'schedule' && res.ok) {
          toaster.show(`${changing ? 'Changed' : 'Scheduled'}. ${BRAND.name} posts it at that time and checks that it is live.`, 'success');
          clear();
          await Promise.all([scheduled.mutate(), month.mutate(), saved.mutate()]);
        } else if (body?.plan) {
          setPlan(body.plan);
          toaster.show(`Nothing was ${changing ? 'changed' : 'scheduled'}. Fix the items marked below, then try again.`, 'warning');
        } else if (res.status === 409) {
          // a draft that changed elsewhere is let go, so what is written here can go on as a post of its own
          if (!changing) setOpened(null);
          toaster.show(`${body?.message ?? 'This post can no longer be changed.'} Your text is still here${changing ? ', so you can copy it' : '. Look at your drafts and posts before you schedule it'}.`, 'warning');
          await Promise.all([scheduled.mutate(), saved.mutate()]);
        } else {
          toaster.show('That did not work. Check the time and the text, then try again.', 'warning');
        }
      } finally {
        setBusy(null);
      }
    },
    [fetch, drafts, localTime, timeZone, master, media, toaster, scheduled, month, saved, opened, changing, clear]
  );

  const picked = channels.data?.filter((c) => drafts[c.id]?.selected) ?? [];
  const allApproved = !!plan && picked.length > 0 && picked.every((c) => approvedNow(drafts[c.id], plan.variants.find((v) => v.integrationId === c.id)));
  const ai = !!status.data?.ai;
  // a change is for the one channel of that post; its text is in the channel's own box
  const mayHaveFiles = picked.some((c) => c.mediaFormats.length) && !status.data?.filesOff;
  const textOnly = media.length ? textOnlyNote(picked) : null;
  const missing = picked.map((c) => missingChoice(c.platform, drafts[c.id].settings)).find(Boolean);

  return (
    <div ref={top} className="flex flex-col gap-[16px] text-textColor max-w-[1100px]">
      <div className="flex flex-wrap items-start justify-between gap-[10px]">
        <div className="flex flex-col">
          <div className="text-[20px] font-[600]">Post once, everywhere</div>
          <div className="text-[13px] opacity-70">
            {composeWords(status.data?.ai).intro} If a version changes after you approve it, {BRAND.name} will not post it.
          </div>
        </div>
        <Link href="/postonce/voice" className="text-[13px] underline whitespace-nowrap">
          Your voice and handles
        </Link>
      </div>

      {opened ? (
        <div className="flex flex-col gap-[6px] border border-newTableBorder rounded-[8px] p-[12px] bg-newBgColorInner text-[14px]">
          <div className="font-[600]">{changing ? `You are changing a scheduled post: ${opened.title}` : 'You are writing a saved draft'}</div>
          {changing ? <div className="text-[13px] opacity-80">Until you save the change, the post goes out as it was.</div> : null}
          {opened.note ? <div className="text-[13px] text-yellow-800 dark:text-yellow-400">{opened.note}</div> : null}
          <button type="button" className="text-[13px] underline self-start py-[4px]" onClick={clear}>
            {changing ? 'Leave the post as it was' : 'Close without saving'}
          </button>
        </div>
      ) : null}

      {changing ? null : channels.isLoading ? (
        <LoadingComponent />
      ) : channels.error ? (
        <div className="text-red-700 dark:text-red-400">Could not load your channels. Refresh the page to try again.</div>
      ) : !channels.data?.length ? (
        <div className="opacity-70">
          Connect a channel first.{' '}
          <Link href="/launches" className="underline">
            Add one on the Calendar page
          </Link>
          .
        </div>
      ) : (
        <div className="flex flex-wrap gap-[8px]">
          {channels.data.map((c) => (
            <ChannelChoice
              key={c.id}
              channel={c}
              checked={!!drafts[c.id]?.selected}
              onChange={(selected) => update(c.id, { ...(drafts[c.id] ?? emptyDraft()), selected })}
            />
          ))}
        </div>
      )}

      {!changing || media.length || mayHaveFiles ? (
        <MasterPost
          caption={master}
          onCaption={setMaster}
          media={media}
          onMedia={(m) => {
            setMedia(m);
            setPlan(null);
          }}
          channels={picked}
          ai={status.data}
          aiError={!!status.error}
          adapting={adapting === 'all'}
          onAdapt={() => adapt()}
        />
      ) : null}

      {picked.map((c) => (
        <ChannelCard
          key={c.id}
          channel={c}
          draft={drafts[c.id]}
          planned={plan?.variants.find((v) => v.integrationId === c.id)}
          // a post that is changed has no master text to write a version from
          ai={ai && !changing}
          adapting={adapting === c.id}
          onChange={(draft) => update(c.id, draft)}
          onRegenerate={() => adapt(c.id)}
        />
      ))}

      <div className="flex flex-wrap items-end gap-[12px]">
        <label className="flex flex-col gap-[6px] text-[14px]">
          When
          <input
            type="datetime-local"
            className={inputClass}
            value={localTime}
            onChange={(e) => {
              setLocalTime(e.target.value);
              setPlan(null);
            }}
          />
        </label>
        <label className="flex flex-col gap-[6px] text-[14px]">
          Time zone
          <input
            className={inputClass}
            value={timeZone}
            onChange={(e) => {
              setTimeZone(e.target.value);
              setPlan(null);
            }}
          />
        </label>
      </div>

      {plan?.problems.map((p, n) => (
        <div key={n} className="text-[13px] text-red-700 dark:text-red-400">
          {p}
        </div>
      ))}
      {textOnly && !plan ? <div className="text-[13px] text-yellow-800 dark:text-yellow-400">{textOnly}</div> : null}

      <div className="flex flex-wrap items-center gap-[12px]">
        <Button secondary className="border border-textItemBlur" disabled={!picked.length || !!busy} loading={busy === 'check'} onClick={() => send('check')}>
          Check
        </Button>
        <span title={missing ?? undefined}>
          <Button disabled={!plan?.ok || !allApproved || !!busy} loading={busy === 'schedule'} onClick={() => send('schedule')}>
            {changing ? 'Save the change' : 'Schedule'}
          </Button>
        </span>
        {changing ? null : (
          <Button
            secondary
            className="border border-textItemBlur"
            disabled={!!busy || (!master.trim() && !media.length && !picked.some((c) => drafts[c.id].caption.trim()))}
            loading={busy === 'draft'}
            onClick={saveDraft}
          >
            Save as draft
          </Button>
        )}
        <div className="text-[13px] opacity-80">
          {plan && !allApproved && picked.length ? `Approve ${changing ? 'it to save the change' : 'every version to schedule'}. ` : ''}
          {plan ? `This post: ${formatUsd(totalUsd(plan))}. ` : ''}
          {month.data ? `Scheduled this month: ${formatUsd(month.data.totalUsd)}.` : ''}
        </div>
      </div>

      <Drafts drafts={saved} openId={opened?.kind === 'draft' ? opened.id : null} onOpen={openDraft} onScheduled={() => Promise.all([scheduled.mutate(), month.mutate()])} />
      <TableImport channels={channels.data ?? []} onSaved={() => saved.mutate()} />

      <div className="flex flex-col">
        <div className="text-[16px] font-[600]">Your posts</div>
        {scheduled.isLoading ? (
          <LoadingComponent />
        ) : scheduled.error ? (
          <div className="text-red-700 dark:text-red-400">Could not load your posts. Refresh the page to try again.</div>
        ) : !scheduled.data?.length ? (
          <div className="opacity-70 text-[13px]">Nothing scheduled yet.</div>
        ) : (
          scheduled.data.map((item) => <ScheduledRow key={item.id} item={item} onChanged={scheduled.mutate} onChange={openPost} />)
        )}
      </div>

      <OwnPosts channels={channels.data ?? []} />
    </div>
  );
};
