import { FC } from 'react';
import Link from 'next/link';

type Channel = { name: string; onlyInSchedule?: boolean; inBetweenSteps?: boolean; disabled?: boolean };

/** D-206: channels the Calendar composer leaves out, because the person has to choose there who can see the post. */
export const OnlyInSchedule: FC<{ integrations: Channel[] }> = ({ integrations }) => {
  const names = integrations.filter((i) => i.onlyInSchedule && !i.inBetweenSteps && !i.disabled).map((i) => i.name);
  if (!names.length) return null;
  return (
    <div className="flex items-center text-[13px] text-textItemBlur">
      <span>
        {names.join(', ')}: write {names.length > 1 ? 'these posts' : 'this post'} in{' '}
        <Link href="/postonce/schedule" className="underline text-newTextColor">
          Schedule
        </Link>
        , where you choose who can see it.
      </span>
    </div>
  );
};
