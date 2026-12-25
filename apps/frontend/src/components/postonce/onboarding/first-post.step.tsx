'use client';

import { FC } from 'react';
import Link from 'next/link';
import { primaryAction } from '@gitroom/frontend/components/postonce/landing/landing.page';

// The last step of the first-run window (D-160). Upstream ended with a video
// about Postiz and left a new user on the calendar, whose composer has none
// of the per-platform checks. This one says what happens next and opens
// Schedule. Every sentence is what Schedule does today, with or without the
// AI key.
const STEPS = [
  'Pick the channels to post to.',
  'Write the text for each one. It is checked against that platform\u2019s rules.',
  'Approve each version, pick a time, and schedule it.',
];

export const FirstPostStep: FC<{
  onBack: () => void;
  /** closes the window only: without it the window stays open on top of Schedule */
  onOpen: () => void;
  onClose: () => void;
}> = ({ onBack, onOpen, onClose }) => (
  <div className="flex flex-col gap-[24px] flex-1 items-center text-center">
    <div className="flex gap-[4px] flex-col">
      <div className="text-[24px] font-semibold">Schedule your first post</div>
      <div className="text-[14px] text-textItemBlur">
        Schedule is where you post once and give every platform its own version.
      </div>
    </div>
    <ol className="flex flex-col gap-[12px] text-start text-[15px] leading-[1.6] max-w-[480px] list-decimal ps-[20px]">
      {STEPS.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
    <p className="text-[14px] text-textItemBlur max-w-[480px]">
      Schedule publishes text today, not pictures or video. A post needs at
      least a minute before it goes out.
    </p>
    <div className="flex flex-col-reverse sm:flex-row items-center gap-[12px] w-full sm:w-auto">
      <button
        type="button"
        onClick={onBack}
        className="min-h-[52px] px-[28px] rounded-[10px] border border-newBorder text-[16px] font-[600] w-full sm:w-auto"
      >
        Back
      </button>
      <Link
        href="/postonce/schedule"
        onClick={onOpen}
        className={primaryAction}
      >
        Open Schedule
      </Link>
      <button
        type="button"
        onClick={onClose}
        className="min-h-[44px] text-[14px] underline"
      >
        Go to the calendar
      </button>
    </div>
  </div>
);
