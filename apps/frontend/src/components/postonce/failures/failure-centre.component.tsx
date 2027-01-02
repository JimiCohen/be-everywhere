'use client';

import React, { FC, useCallback, useState } from 'react';
import useSWR from 'swr';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { clsx } from 'clsx';
import {
  ACTION_DONE,
  ACTION_LABELS,
  FAILURES_REFRESH_MS,
  skipConfirm,
  actionsFor,
  deepLink,
  describeFailure,
  reconnectLink,
  type FailureAction,
  type FailureItem,
} from './failure-centre';
import { PhoneAlertsComponent } from './phone-alerts.component';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

const useFailures = () => {
  const fetch = useFetch();
  return useSWR<FailureItem[]>(
    '/postonce/failures',
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Failed to load failures');
      return res.json();
    },
    { refreshInterval: FAILURES_REFRESH_MS }
  );
};

const FailureRow: FC<{
  item: FailureItem;
  highlighted: boolean;
  suggested: FailureAction | null;
  busy: FailureAction | null;
  onAction: (item: FailureItem, action: FailureAction) => void;
}> = ({ item, highlighted, suggested, busy, onAction }) => {
  const d = describeFailure(item);
  const actions = actionsFor(item);
  const reconnect = reconnectLink(item);
  return (
    <div
      className={clsx(
        'flex flex-col gap-[10px] bg-newBgColorInner border rounded-[8px] p-[16px]',
        highlighted ? 'border-forth' : 'border-newTableBorder'
      )}
    >
      <div className="flex items-center gap-[10px]">
        {item.account.picture ? (
          <img src={item.account.picture} alt="" className="w-[32px] h-[32px] rounded-full" />
        ) : null}
        <div className="flex flex-col">
          <div className="text-[15px] font-[600]">{d.title}</div>
          <div className="text-[12px] opacity-70">
            {item.account.name}
            {d.when ? ` · planned for ${d.when}` : ''}
          </div>
        </div>
      </div>
      <div className="text-[13px] opacity-80 line-clamp-3 whitespace-pre-wrap">{item.caption}</div>
      <div className="text-[14px]">{d.reason}</div>
      <div className="text-[13px] opacity-70">{d.hint}</div>
      {reconnect ? (
        <Link className="text-[13px] underline self-start" href={reconnect.href}>
          {reconnect.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap gap-[8px]">
        {actions.map((action) => (
          <Button
            key={action}
            secondary={suggested ? action !== suggested : action !== actions[0]}
            className="border border-textItemBlur"
            loading={busy === action}
            disabled={!!busy}
            onClick={() => onAction(item, action)}
          >
            {ACTION_LABELS[action]}
          </Button>
        ))}
      </div>
    </div>
  );
};

export const FailureCentreComponent: FC = () => {
  const fetch = useFetch();
  const toaster = useToaster();
  const { targetId, action: linkAction } = deepLink(new URLSearchParams(useSearchParams()?.toString() ?? ''));
  const { data, isLoading, error, mutate } = useFailures();
  const [busy, setBusy] = useState<{ id: string; action: FailureAction } | null>(null);

  const run = useCallback(
    async (item: FailureItem, action: FailureAction) => {
      if (action === 'skip') {
        const ask = skipConfirm(item);
        if (!(await deleteDialog(ask.message, ask.yes, undefined, ask.no, true))) return;
      }
      setBusy({ id: item.id, action });
      try {
        const res = await fetch(`/postonce/failures/${item.id}/${action}`, { method: 'POST' });
        if (!res.ok) {
          toaster.show('That did not work. The post may have changed; the list is up to date now.', 'warning');
        } else if (action === 'reschedule') {
          const slot: { localTime: string; timeZone: string } = await res.json();
          toaster.show(`Moved to ${slot.localTime.replace('T', ' ')} (${slot.timeZone}).`, 'success');
        } else {
          toaster.show(ACTION_DONE[action], 'success');
        }
      } finally {
        setBusy(null);
        await mutate();
      }
    },
    [fetch, toaster, mutate]
  );

  const items = data ?? [];
  // the post an alert link points at comes first
  const ordered = targetId ? [...items.filter((i) => i.id === targetId), ...items.filter((i) => i.id !== targetId)] : items;

  return (
    <div className="flex flex-col gap-[16px] text-textColor max-w-[900px]">
      <div className="flex flex-wrap items-center justify-between gap-[12px]">
        <div className="flex flex-col">
          <div className="text-[20px] font-[600]">Posts that need you</div>
          <div className="text-[13px] opacity-70">Posts that did not go out, or that {BRAND.name} could not confirm.</div>
        </div>
        <PhoneAlertsComponent />
      </div>

      {isLoading ? (
        <LoadingComponent />
      ) : error ? (
        <div className="text-red-700 dark:text-red-400">Could not load the list. Refresh the page to try again.</div>
      ) : !ordered.length ? (
        <div className="opacity-70">Nothing needs you right now. Every scheduled post is on track.</div>
      ) : (
        ordered.map((item) => (
          <FailureRow
            key={item.id}
            item={item}
            highlighted={item.id === targetId}
            suggested={item.id === targetId && linkAction && actionsFor(item).includes(linkAction) ? linkAction : null}
            busy={busy?.id === item.id ? busy.action : null}
            onAction={run}
          />
        ))
      )}
    </div>
  );
};
