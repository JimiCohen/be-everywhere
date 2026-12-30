'use client';

import React, { FC } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { collaboratorWords, invitationsToAsk, type CollaboratorStatus, type ScheduledItem } from './schedule';

/** Asked at the platform once per visit and on a click, because it counts against the account's limits; the server stores none of it. */
const useCollaboratorStatuses = (item: ScheduledItem) => {
  const fetch = useFetch();
  return useSWR<CollaboratorStatus[]>(
    invitationsToAsk(item) ? `/postonce/schedule/${item.id}/collaborators` : null,
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Failed to load the invitations');
      return res.json();
    },
    { revalidateOnFocus: false, revalidateIfStale: false, shouldRetryOnError: false }
  );
};

/** The people invited to share a post and, once it is live, what became of each invitation (D-200). */
export const Collaborators: FC<{ item: ScheduledItem }> = ({ item }) => {
  const statuses = useCollaboratorStatuses(item);
  if (!item.collaborators.length) return null;
  return (
    <div className="flex flex-col gap-[2px] text-[13px]">
      {statuses.data ? (
        statuses.data.map((s) => <div key={s.name}>{collaboratorWords(s, item.platformName)}</div>)
      ) : (
        <div>
          Collaborators: {item.collaborators.map((name) => `@${name}`).join(', ')}
        </div>
      )}
      {statuses.error ? <div>{item.platformName} did not say just now what became of the invitations. Try again in a minute.</div> : null}
      {invitationsToAsk(item) ? (
        <button type="button" disabled={statuses.isValidating} className="underline self-start disabled:opacity-50" onClick={() => statuses.mutate()}>
          Check the invitations again
        </button>
      ) : null}
    </div>
  );
};
