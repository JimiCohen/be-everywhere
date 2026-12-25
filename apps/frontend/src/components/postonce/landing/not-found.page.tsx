import { FC } from 'react';
import Link from 'next/link';
import { PostOnceWordmark } from '@gitroom/frontend/components/postonce/branding/postonce.logo';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { primaryAction } from '@gitroom/frontend/components/postonce/landing/landing.page';

export const NOT_FOUND_TITLE = `${BRAND.name}: page not found`;

// What an address nothing answers shows, with a real 404 status (D-152). The
// start page sends a signed-in visitor on to the app and shows everyone else
// the landing page.
export const NotFoundPage: FC = () => (
  <main lang="en" dir="ltr" className="bg-newBgColor min-h-screen text-newTextColor flex flex-col">
    <div className="w-full max-w-[1040px] mx-auto px-[20px] lg:px-[32px] flex flex-col flex-1">
      <header className="flex items-center min-h-[76px]">
        <PostOnceWordmark />
      </header>
      <section className="flex flex-col gap-[16px] pt-[32px] pb-[80px] lg:pt-[72px] max-w-[760px]">
        <div className="text-[14px] text-textItemBlur">Error 404</div>
        <h1 className="text-[36px] leading-[1.1] lg:text-[56px] font-[700] -tracking-[0.5px] lg:-tracking-[1px]">
          This page does not exist.
        </h1>
        <p className="text-[18px] leading-[1.5] text-textItemBlur">
          The address may be mistyped, or the page may have been moved.
        </p>
        <div className="pt-[4px]">
          <Link href="/" className={primaryAction}>
            Go to the start page
          </Link>
        </div>
      </section>
    </div>
  </main>
);
