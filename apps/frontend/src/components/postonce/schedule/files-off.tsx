import { FC } from 'react';
import Link from 'next/link';

/** D-210: Schedule cannot send files while the worker cannot read them. Only the owner's workspace has the Calendar to go to. */
export const FilesOff: FC<{ text: string; calendar: boolean }> = ({ text, calendar }) => (
  <div className="text-[13px] text-yellow-800 dark:text-yellow-400">
    {text}
    {calendar ? (
      <>
        {' '}
        Use the{' '}
        <Link href="/launches" className="underline">
          Calendar
        </Link>{' '}
        for them. Channels that can be posted to only from Schedule have to wait.
      </>
    ) : null}
  </div>
);
