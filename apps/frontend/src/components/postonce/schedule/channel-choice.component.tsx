import { FC } from 'react';
import clsx from 'clsx';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import type { ScheduleChannelItem } from './schedule';

/** One channel to tick. Why it cannot be ticked, and who will see the post, stand under it: a phone shows no tooltip (AR-3.6). */
export const ChannelChoice: FC<{ channel: ScheduleChannelItem; checked: boolean; onChange: (checked: boolean) => void }> = ({ channel, checked, onChange }) => {
  const usable = channel.canPublish && channel.ready;
  const note = !channel.canPublish ? `${BRAND.name} cannot post here yet` : !channel.ready ? 'Reconnect this channel first' : channel.seenBy;
  return (
    <label
      className={clsx(
        'flex items-center gap-[6px] text-[13px] border border-newTableBorder rounded-[8px] px-[10px] py-[6px] min-h-[38px]',
        usable ? 'cursor-pointer' : 'opacity-50'
      )}
    >
      <input type="checkbox" disabled={!usable} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="flex flex-col">
        <span>
          {channel.platformName} · {channel.name}
        </span>
        {!!note && <span className="text-[12px] opacity-70">{note}</span>}
      </span>
    </label>
  );
};
