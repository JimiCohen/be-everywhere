'use client';

import React, { FC, useCallback, useState } from 'react';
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
  emptyDraft,
  formatUsd,
  rowNote,
  stateLabel,
  textOnlyNote,
  totalUsd,
  withCaption,
  type ComposedVariant,
  type Draft,
  type ScheduleChannelItem,
  type ScheduledItem,
  type SchedulePlan,
} from './schedule';
import { ChannelCard } from './channel-card.component';
import { useScheduledPosts } from './calendar-state.component';
import { missingChoice } from './posting-screens';
import { MasterPost, useComposeStatus, type MasterMedia } from './master-post.component';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

const useScheduleChannels = () => {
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

const ScheduledRow: FC<{ item: ScheduledItem; onChanged: () => Promise<unknown> }> = ({ item, onChanged }) => {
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
        <button type="button" disabled={cancelling} className="text-[13px] underline self-start disabled:opacity-50" onClick={cancel}>
          Cancel this post
        </button>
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
  const [busy, setBusy] = useState<'check' | 'schedule' | null>(null);
  const [adapting, setAdapting] = useState<string | null>(null);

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

  const send = useCallback(
    async (action: 'check' | 'schedule') => {
      setBusy(action);
      try {
        const res = await fetch(action === 'check' ? '/postonce/schedule/check' : '/postonce/schedule', {
          method: 'POST',
          body: JSON.stringify(buildRequest(drafts, localTime, timeZone, { masterCaption: master, mediaIds: media.map((m) => m.id) })),
        });
        const body = await res.json().catch(() => null);
        if (action === 'check' && res.ok) {
          setPlan(body);
        } else if (action === 'schedule' && res.ok) {
          toaster.show(`Scheduled. ${BRAND.name} posts it at that time and checks that it is live.`, 'success');
          setDrafts({});
          setMaster('');
          setMedia([]);
          setPlan(null);
          await Promise.all([scheduled.mutate(), month.mutate()]);
        } else if (body?.plan) {
          setPlan(body.plan);
          toaster.show('Nothing was scheduled. Fix the items marked below, then try again.', 'warning');
        } else {
          toaster.show('That did not work. Check the time and the text, then try again.', 'warning');
        }
      } finally {
        setBusy(null);
      }
    },
    [fetch, drafts, localTime, timeZone, master, media, toaster, scheduled, month]
  );

  const picked = channels.data?.filter((c) => drafts[c.id]?.selected) ?? [];
  const allApproved = !!plan && picked.length > 0 && picked.every((c) => approvedNow(drafts[c.id], plan.variants.find((v) => v.integrationId === c.id)));
  const ai = !!status.data?.ai;
  const textOnly = media.length ? textOnlyNote(picked) : null;
  const missing = picked.map((c) => missingChoice(c.platform, drafts[c.id].settings)).find(Boolean);

  return (
    <div className="flex flex-col gap-[16px] text-textColor max-w-[1100px]">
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

      {channels.isLoading ? (
        <LoadingComponent />
      ) : channels.error ? (
        <div className="text-red-400">Could not load your channels. Refresh the page to try again.</div>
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
          {channels.data.map((c) => {
            const usable = c.canPublish && c.ready;
            return (
              <label
                key={c.id}
                className={clsx('flex items-center gap-[6px] text-[13px] border border-newTableBorder rounded-[8px] px-[10px] h-[38px]', usable ? 'cursor-pointer' : 'opacity-50')}
                title={!c.canPublish ? `${BRAND.name} cannot publish here yet.` : !c.ready ? 'Reconnect this channel first.' : ''}
              >
                <input
                  type="checkbox"
                  disabled={!usable}
                  checked={!!drafts[c.id]?.selected}
                  onChange={(e) => update(c.id, { ...(drafts[c.id] ?? emptyDraft()), selected: e.target.checked })}
                />
                {c.platformName} · {c.name}
              </label>
            );
          })}
        </div>
      )}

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

      {picked.map((c) => (
        <ChannelCard
          key={c.id}
          channel={c}
          draft={drafts[c.id]}
          planned={plan?.variants.find((v) => v.integrationId === c.id)}
          ai={ai}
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
        <div key={n} className="text-[13px] text-red-400">
          {p}
        </div>
      ))}
      {textOnly && !plan ? <div className="text-[13px] text-yellow-400">{textOnly}</div> : null}

      <div className="flex flex-wrap items-center gap-[12px]">
        <Button secondary disabled={!picked.length || !!busy} loading={busy === 'check'} onClick={() => send('check')}>
          Check
        </Button>
        <span title={missing ?? undefined}>
          <Button disabled={!plan?.ok || !allApproved || !!busy} loading={busy === 'schedule'} onClick={() => send('schedule')}>
            Schedule
          </Button>
        </span>
        <div className="text-[13px] opacity-80">
          {plan && !allApproved && picked.length ? 'Approve every version to schedule. ' : ''}
          {plan ? `This post: ${formatUsd(totalUsd(plan))}. ` : ''}
          {month.data ? `Scheduled this month: ${formatUsd(month.data.totalUsd)}.` : ''}
        </div>
      </div>

      <div className="flex flex-col">
        <div className="text-[16px] font-[600]">Your posts</div>
        {scheduled.isLoading ? (
          <LoadingComponent />
        ) : scheduled.error ? (
          <div className="text-red-400">Could not load your posts. Refresh the page to try again.</div>
        ) : !scheduled.data?.length ? (
          <div className="opacity-70 text-[13px]">Nothing scheduled yet.</div>
        ) : (
          scheduled.data.map((item) => <ScheduledRow key={item.id} item={item} onChanged={scheduled.mutate} />)
        )}
      </div>
    </div>
  );
};
