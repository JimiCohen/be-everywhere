import { FC } from 'react';
import clsx from 'clsx';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

// Be Everywhere mark (D-064): a centre point (you), an open ring (your reach)
// and a lime dot breaking out through the gap (the post landing everywhere).
// The same drawing is public/be-everywhere-logo.svg, the favicon and the app
// icons. Every copy uses the same gradient, so a shared id is safe.
export const PostOnceMark: FC<{ size?: number; className?: string }> = ({
  size = 60,
  className,
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 60 60"
    fill="none"
    role="img"
    aria-label={BRAND.name}
    className={className}
  >
    <defs>
      <linearGradient
        id="be-everywhere-tile"
        x1="0"
        y1="0"
        x2="60"
        y2="60"
        gradientUnits="userSpaceOnUse"
      >
        <stop offset="0" stopColor="#612BD3" />
        <stop offset="1" stopColor="#2563EB" />
      </linearGradient>
    </defs>
    <rect width="60" height="60" rx="15" fill="url(#be-everywhere-tile)" />
    <path
      d="M41.49 29.12A15 15 0 1 1 30.88 18.51"
      stroke="white"
      strokeWidth="5.5"
      strokeLinecap="round"
    />
    <circle cx="27" cy="33" r="6.5" fill="white" />
    <circle cx="44" cy="16" r="5.5" fill="#C6F432" />
  </svg>
);

export const PostOnceWordmark: FC<{ className?: string }> = ({ className }) => (
  <div className={clsx('flex items-center gap-[10px]', className)}>
    <PostOnceMark size={36} />
    <span className="text-[24px] font-[700] -tracking-[0.5px] whitespace-nowrap">
      {BRAND.name}
    </span>
  </div>
);
