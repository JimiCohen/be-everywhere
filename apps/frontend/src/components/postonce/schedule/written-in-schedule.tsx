'use client';

import { FC, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { Button } from '@gitroom/react/form/button';

/**
 * Shown in place of the calendar's composer for a workspace that writes its posts in Schedule (D-195):
 * the server refuses a post saved there, so nobody is let to type one first and lose it.
 */
export const WrittenInSchedule: FC = () => {
  const router = useRouter();
  const modal = useModals();
  const open = useCallback(() => {
    modal.closeAll();
    router.push('/postonce/schedule');
  }, [modal, router]);
  const close = useCallback(() => modal.closeAll(), [modal]);

  return (
    <div className="flex flex-1 items-center justify-center p-[24px]">
      <div className="flex flex-col gap-[16px] max-w-[440px] bg-newBgColorInner text-textColor rounded-[12px] p-[24px] text-center">
        <div className="text-[18px] font-[600]">Posts are written in Schedule</div>
        <div>Write it once there and each platform gets its own version.</div>
        <div className="flex gap-[12px] justify-center">
          <Button onClick={open}>Open Schedule</Button>
          <Button secondary={true} className="border border-textItemBlur" onClick={close}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
};
