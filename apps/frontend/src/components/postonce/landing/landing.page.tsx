import { FC, ReactNode } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { GUIDES_PATH } from '@gitroom/frontend/components/postonce/guides/guides';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { PostOnceWordmark } from '@gitroom/frontend/components/postonce/branding/postonce.logo';

// The page a signed-out visitor sees at / (D-150). Every sentence says what
// the product does today. What can change without a release comes in as a
// prop: whether sign-up is open, which platforms are proven (D-151), whether
// the AI that drafts versions is switched on, and whether the privacy and
// terms pages are public (D-062). No price is shown: none has been decided.
// The steps describe posting once (the Schedule screen), not upstream's
// calendar composer, which has none of these checks (D-156).
export const LANDING_TITLE = `${BRAND.name}: post once, a version for every platform`;
export const LANDING_DESCRIPTION = `${BRAND.name}: one post, a version for each platform. Each version is checked against that platform's rules and published at the time you choose.`;

// The day (UTC) the words of this page last changed; the sitemap gives it to
// search engines (D-161). A test holds a fingerprint of the words: changing
// them stops that test, which asks for this day to be moved. A setting that
// changes the page on the server (sign-up opened, the AI switched on) does
// not move it.
export const LANDING_UPDATED = '2026-12-30';

// What search engines and assistants are told beside the words (D-161): who
// runs the site and what the product is. Only what holds today, whatever the
// settings: no price, rating, review or user count, because none exists.
const ORGANIZATION_ID = `${BRAND.url}/#organization`;
export const LANDING_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': ORGANIZATION_ID,
      name: BRAND.operator,
      url: BRAND.url,
      logo: `${BRAND.url}${BRAND.icon}`,
    },
    {
      '@type': 'SoftwareApplication',
      name: BRAND.name,
      url: BRAND.url,
      description: LANDING_DESCRIPTION,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web',
      image: `${BRAND.url}${BRAND.shareImage}`,
      publisher: { '@id': ORGANIZATION_ID },
    },
  ],
};

// The main action of a public page: as tall as the sign-in button, full width on a phone
export const primaryAction =
  'min-h-[52px] px-[28px] rounded-[10px] bg-btnPrimary text-white text-[16px] font-[600] inline-flex items-center justify-center w-full sm:w-auto';
// Any other link: still a 44 px target (AR-7.4)
const textLink = 'min-h-[44px] inline-flex items-center underline';

const Step: FC<{ number: number; title: string; children: ReactNode }> = ({ number, title, children }) => (
  <li className="flex gap-[16px] rounded-[12px] border border-newBorder bg-newBgColorInner p-[20px]">
    <div className="w-[32px] h-[32px] shrink-0 rounded-full bg-btnPrimary text-white text-[15px] font-[700] flex items-center justify-center">
      {number}
    </div>
    <div className="flex flex-col gap-[6px]">
      <h3 className="text-[18px] font-[600]">{title}</h3>
      <p className="text-[15px] leading-[1.6] text-textItemBlur">{children}</p>
    </div>
  </li>
);

const Question: FC<{ title: string; children: ReactNode }> = ({ title, children }) => (
  <div className="flex flex-col gap-[6px]">
    <h3 className="text-[18px] font-[600]">{title}</h3>
    <div className="text-[15px] leading-[1.6] text-textItemBlur">{children}</div>
  </div>
);

const PlatformNames: FC<{ names: string[]; working?: boolean }> = ({ names, working }) => (
  <ul className="flex flex-wrap gap-[8px]">
    {names.map((name) => (
      <li
        key={name}
        className={clsx(
          'h-[36px] px-[14px] rounded-full border border-newBorder inline-flex items-center gap-[8px] text-[14px]',
          !working && 'text-textItemBlur'
        )}
      >
        {working && <span className="w-[8px] h-[8px] rounded-full bg-green-400" />}
        {name}
      </li>
    ))}
  </ul>
);

export const LandingPage: FC<{
  /** sign-up is open: the same answer the sign-in pages use (D-095) */
  canRegister: boolean;
  /** platform names, as `landingPlatforms()` gives them */
  platforms: { working: string[]; building: string[] };
  /** the AI that drafts each platform's version is switched on */
  drafts: boolean;
  /** the privacy and terms pages are public */
  legalLinks: boolean;
  /** the guides at /blog are public (D-188) */
  guides?: boolean;
}> = ({ canRegister, platforms, drafts, legalLinks, guides = false }) => (
  <main lang="en" dir="ltr" className="bg-newBgColor min-h-screen text-newTextColor">
    {/* data, not script: `<` is escaped so no text in it can close the tag */}
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(LANDING_STRUCTURED_DATA).replace(/</g, '\\u003c') }}
    />
    <div className="max-w-[1040px] mx-auto px-[20px] lg:px-[32px] flex flex-col">
      <header className="flex items-center justify-between min-h-[76px]">
        <PostOnceWordmark />
        {canRegister && (
          <Link href="/auth/login" className={textLink}>
            Sign in
          </Link>
        )}
      </header>

      <section className="flex flex-col gap-[20px] pt-[32px] pb-[48px] lg:pt-[72px] lg:pb-[80px] max-w-[760px]">
        {/* on a narrow phone the size follows the screen, so the second line never breaks in two */}
        <h1 className="text-[length:clamp(32px,11.5vw,44px)] lg:text-[72px] leading-[1.05] font-[700] -tracking-[0.5px] lg:-tracking-[1.5px]">
          <span className="block">Post once.</span>
          <span className="block">Be everywhere.</span>
        </h1>
        <p className="text-[18px] lg:text-[20px] leading-[1.5] text-textItemBlur">
          One post, a version for each platform. Every version is checked
          against that platform&apos;s rules and published at the time you
          choose.
        </p>
        {canRegister ? (
          <div className="pt-[4px]">
            <Link href="/auth" className={primaryAction}>
              Create your account
            </Link>
          </div>
        ) : (
          <div className="flex flex-col gap-[12px] pt-[4px]">
            <p className="text-[15px] leading-[1.6]">
              New accounts are not open yet, and there is no opening date. If
              you already have one, sign in.
            </p>
            <div>
              <Link href="/auth/login" className={primaryAction}>
                Sign in
              </Link>
            </div>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-[16px] py-[40px] border-t border-newBorder">
        <h2 className="text-[28px] font-[700]">How posting once works</h2>
        <ol className="grid gap-[12px] lg:grid-cols-2">
          <Step number={1} title="Connect your accounts">
            Link the accounts you post from. Their access tokens are stored
            encrypted.
          </Step>
          <Step number={2} title={drafts ? 'Write once' : 'Write each version'}>
            {drafts
              ? `Write your post one time. ${BRAND.name} drafts a version for each platform it has writing rules for. Every draft is checked so that its numbers, links, handles and quotes all come from what you wrote. You write the other versions yourself, and any version it could not draft.`
              : 'Drafting the versions for you is built, but not switched on yet. Until it is, you write the version for each platform yourself.'}
          </Step>
          <Step number={3} title="Check and approve">
            Each version is checked against that platform&apos;s rules, such
            as length, hashtags and mentions. Nothing is cut or changed
            without telling you, and a version goes out only after you
            approve it.
          </Step>
          <Step number={4} title="Schedule">
            Pick a time. Each version is published then and, where the
            platform allows it, read back so you know it is really there. A
            post that fails is marked as failed in the app, never as sent.
          </Step>
        </ol>
        <p className="text-[15px] leading-[1.6] text-textItemBlur">
          Posting once works for text today. Pictures and video to Instagram,
          Facebook Pages, Threads, LinkedIn and X, and video to TikTok and
          YouTube, are built and not switched on yet.
        </p>
      </section>

      <section className="flex flex-col gap-[16px] py-[40px] border-t border-newBorder">
        <h2 className="text-[28px] font-[700]">Which platforms work today?</h2>
        {platforms.working.length ? (
          <>
            <h3 className="text-[16px] font-[600]">Working today</h3>
            <PlatformNames working names={platforms.working} />
          </>
        ) : (
          <p className="text-[15px] leading-[1.6]">None is switched on yet.</p>
        )}
        {!!platforms.building.length && (
          <>
            <h3 className="text-[16px] font-[600]">
              Built and still being switched on
            </h3>
            <PlatformNames names={platforms.building} />
            <p className="text-[15px] leading-[1.6] text-textItemBlur">
              A platform is listed as working only after a real post has gone
              out from this site and been checked on the platform.
            </p>
          </>
        )}
      </section>

      <section className="flex flex-col gap-[20px] py-[40px] border-t border-newBorder max-w-[760px]">
        <h2 className="text-[28px] font-[700]">Questions</h2>
        <Question title={`What does ${BRAND.name} do?`}>
          <p>
            It is a scheduler for social media. You write a post, pick the
            accounts it should go to and set a time. Each platform has its own
            rules, such as length, hashtags and mentions, so each account
            needs its own version of the post. Posting once does not accept
            the same text pasted on two platforms.
          </p>
        </Question>
        <Question title="Can I take an account&apos;s access back?">
          <p>
            Yes. You connect each account yourself and can disconnect it at
            any time. Disconnecting deletes the access {BRAND.name} stored for
            that account. Where it can, it also asks the platform to cancel
            that access. Where it cannot, it tells you, so you can remove it
            in the platform&apos;s own settings.
          </p>
        </Question>
        <Question title="What is not ready yet?">
          <ul className="list-disc ps-[20px]">
            {!canRegister && (
              <li>New accounts. People who already have one can sign in.</li>
            )}
            <li>
              Pictures and video. Posting once publishes text. Pictures and
              video to Instagram, Facebook Pages, Threads, LinkedIn and X, and
              video to TikTok and YouTube, are built and not switched on yet.
            </li>
            {!drafts && (
              <li>Drafting the versions for you. You write each one yourself.</li>
            )}
          </ul>
        </Question>
      </section>

      <footer className="flex flex-col gap-[4px] py-[24px] border-t border-newBorder text-[14px] text-textItemBlur">
        <div>
          {BRAND.name} is run by {BRAND.operator}, {BRAND.operatorForm}.
        </div>
        <div className="flex flex-wrap gap-x-[20px]">
          {legalLinks && (
            <>
              <Link href="/privacy" className={textLink}>
                Privacy Policy
              </Link>
              <Link href="/terms" className={textLink}>
                Terms of Service
              </Link>
            </>
          )}
          <Link href="/source" className={textLink}>
            Source code
          </Link>
          {guides && (
            <Link href={GUIDES_PATH} className={textLink}>
              Guides
            </Link>
          )}
        </div>
      </footer>
    </div>
  </main>
);
