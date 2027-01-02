import { FC, ReactNode } from 'react';
import { Metadata } from 'next';
import Link from 'next/link';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { PostOnceWordmark } from '@gitroom/frontend/components/postonce/branding/postonce.logo';
import {
  GUIDES_PATH,
  guidesOn,
} from '@gitroom/frontend/components/postonce/guides/guides';

// Shared frame for the public privacy and terms pages (D-062).
export const LEGAL_UPDATED = '30 December 2026';

// The pages stay off (404) until the owner approves the wording and the
// contact mailbox exists. A runtime setting, so turning them on needs no build:
// POSTONCE_LEGAL_PAGES=draft shows them marked as a draft, for the owner to
// read on the site (D-154); =true is the owner's approval and shows them as
// they are.
export const legalPagesState = (): 'off' | 'draft' | 'on' => {
  const setting = process.env.POSTONCE_LEGAL_PAGES;
  return setting === 'true' ? 'on' : setting === 'draft' ? 'draft' : 'off';
};

export const legalPagesOn = () => legalPagesState() !== 'off';

// A draft is for the owner to read, not for search engines
export const legalMetadata = (
  title: string,
  description: string
): Metadata => ({
  title,
  description,
  ...(legalPagesState() === 'draft'
    ? { robots: { index: false, follow: false } }
    : {}),
});

// a 44 px target each (AR-7.4)
export const footerLink = 'min-h-[44px] inline-flex items-center underline';

// The offer of the source code, wherever people use the app (D-178)
export const SourceLink: FC = () => (
  <Link className={footerLink} href="/source">
    Source code
  </Link>
);

// Shown under the sign-in pages (D-167). Platforms look for both links before
// anyone signs in; a link to a page that is off would answer 404. A draft is
// only linked from the other draft.
export const LegalLinks: FC<{ draft?: boolean; children?: ReactNode }> = ({
  draft = false,
  children,
}) => (
  <div className="flex flex-wrap gap-x-[16px] text-[14px]">
    {(draft || legalPagesState() === 'on') && (
      <>
        <Link className={footerLink} href="/privacy">
          Privacy Policy
        </Link>
        <Link className={footerLink} href="/terms">
          Terms of Service
        </Link>
      </>
    )}
    <SourceLink />
    {guidesOn() && (
      <Link className={footerLink} href={GUIDES_PATH}>
        Guides
      </Link>
    )}
    {children}
  </div>
);

export const LegalLink: FC<{ href: string; children: ReactNode }> = ({
  href,
  children,
}) => (
  <a className="underline break-words" href={href}>
    {children}
  </a>
);

export const ContactLink: FC<{ subject?: string }> = ({ subject }) => (
  <LegalLink
    href={`mailto:${BRAND.contactEmail}${
      subject ? `?subject=${encodeURIComponent(subject)}` : ''
    }`}
  >
    {BRAND.contactEmail}
  </LegalLink>
);

export const LegalList: FC<{ children: ReactNode }> = ({ children }) => (
  <ul className="list-disc ps-[20px] flex flex-col gap-[4px]">{children}</ul>
);

// The id is an address of its own: /privacy#deleting-your-data is what a
// platform's review form asks for (D-167)
export const LegalSection: FC<{
  title: string;
  id?: string;
  children: ReactNode;
}> = ({ title, id, children }) => (
  <section id={id} className="flex flex-col gap-[8px]">
    <h2 className="text-[20px] font-[600]">{title}</h2>
    <div className="flex flex-col gap-[8px] text-[15px] leading-[1.6] text-textItemBlur">
      {children}
    </div>
  </section>
);

// The frame of every public page that is not the landing page: the wordmark
// on top, the links below
export const PublicFrame: FC<{ draft?: boolean; children: ReactNode }> = ({
  draft = false,
  children,
}) => (
  <div lang="en" dir="ltr" className="bg-newBgColor min-h-screen text-newTextColor">
    <div className="max-w-[760px] mx-auto px-[24px] py-[48px] flex flex-col gap-[32px]">
      <div>
        <Link
          href="/"
          aria-label={BRAND.name}
          className="min-h-[44px] inline-flex items-center"
        >
          <PostOnceWordmark />
        </Link>
      </div>
      {children}
      <div className="border-t border-newBorder pt-[16px]">
        <LegalLinks draft={draft}>
          <a className={footerLink} href={`mailto:${BRAND.contactEmail}`}>
            {BRAND.contactEmail}
          </a>
        </LegalLinks>
      </div>
    </div>
  </div>
);

// `standing` is for a page that POSTONCE_LEGAL_PAGES does not switch
export const LegalPage: FC<{
  title: string;
  standing?: boolean;
  children: ReactNode;
}> = ({ title, standing = false, children }) => {
  const draft = !standing && legalPagesState() === 'draft';
  return (
    <PublicFrame draft={draft}>
      {draft && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-[10px] p-[16px] text-amber-800 dark:text-amber-400 text-[14px] leading-[1.6]">
          <strong>Draft.</strong> This text is waiting for review by{' '}
          {BRAND.operator} and is not in force yet.
        </div>
      )}
      <div className="flex flex-col gap-[4px]">
        <h1 className="text-[32px] font-[700]">{title}</h1>
        <div className="text-[14px] text-textItemBlur">
          Last updated {LEGAL_UPDATED}
        </div>
      </div>
      {children}
    </PublicFrame>
  );
};
