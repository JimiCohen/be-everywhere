import { FC } from 'react';

// What the empty channel list shows (D-160). Upstream's drawing carries the
// logos of platforms this site cannot post to. This one shows open slots and
// no platform at all, so it never promises one. It takes its colours from the
// theme, so one drawing serves dark and light.
export const NoChannelsArt: FC = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="125"
    height="96"
    viewBox="0 0 125 96"
    fill="none"
    aria-hidden="true"
    className="mx-auto text-textItemBlur"
  >
    <circle
      cx="28"
      cy="56"
      r="19"
      stroke="currentColor"
      strokeWidth="2"
      strokeDasharray="5 5"
    />
    <circle
      cx="97"
      cy="56"
      r="19"
      stroke="currentColor"
      strokeWidth="2"
      strokeDasharray="5 5"
    />
    <circle
      cx="62.5"
      cy="46"
      r="27"
      className="fill-newBgColorInner"
      stroke="currentColor"
      strokeWidth="2"
    />
    <path
      d="M62.5 35v22M51.5 46h22"
      className="text-btnPrimary"
      stroke="currentColor"
      strokeWidth="4"
      strokeLinecap="round"
    />
  </svg>
);
