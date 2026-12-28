import { FC } from 'react';
import Link from 'next/link';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import {
  PublicFrame,
  footerLink,
} from '@gitroom/frontend/components/postonce/legal/legal.page';
import { GUIDE_BODIES } from '@gitroom/frontend/components/postonce/guides/guides.bodies';
import {
  GUIDES,
  GUIDES_PATH,
  Guide,
  guideJsonLd,
  guidePath,
  shownGuides,
} from '@gitroom/frontend/components/postonce/guides/guides';

// 2026-12-25 as "25 December 2026", whatever the clock of the server says
const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

const Day: FC<{ date: string }> = ({ date }) => (
  <time dateTime={date}>{day(date)}</time>
);

// The words of a guide are plain HTML, so its headings, lists and tables are
// styled from here
const words =
  'flex flex-col gap-[12px] text-[15px] leading-[1.6] text-textItemBlur [&_h2]:mt-[16px] [&_h2]:text-[20px] [&_h2]:font-[600] [&_h2]:text-newTextColor [&_h3]:text-[16px] [&_h3]:font-[600] [&_h3]:text-newTextColor [&_strong]:text-newTextColor [&_a]:underline [&_a]:break-words [&_ul]:list-disc [&_ul]:ps-[20px] [&_ol]:list-decimal [&_ol]:ps-[20px] [&_li]:mt-[4px] [&_table]:block [&_table]:overflow-x-auto [&_table]:text-[14px] [&_th]:p-[8px] [&_th]:text-start [&_th]:border [&_th]:border-newBorder [&_th]:text-newTextColor [&_td]:p-[8px] [&_td]:align-top [&_td]:border [&_td]:border-newBorder';

// A guide that is not shown is not named either: a link to it would answer
// not found. The sentence that names it is marked in the words of the guide.
const guideWords = (guide: Guide) => {
  const shown = shownGuides().map((entry) => entry.slug);
  return GUIDES.filter((entry) => !shown.includes(entry.slug)).reduce(
    (html, hidden) =>
      html
        .split(`<span data-guide="${hidden.slug}">`)
        .map((part, index) =>
          index ? part.slice(part.indexOf('</span>') + '</span>'.length) : part
        )
        .join(''),
    GUIDE_BODIES[guide.slug]
  );
};

export const GuidePage: FC<{ guide: Guide }> = ({ guide }) => (
  <PublicFrame>
    <script
      type="application/ld+json"
      // "<" written as its code, so no title can close the tag
      dangerouslySetInnerHTML={{
        __html: JSON.stringify(guideJsonLd(guide)).replace(/</g, '\\u003c'),
      }}
    />
    <article className="flex flex-col gap-[24px]">
      <div className="flex flex-col gap-[4px]">
        <h1 className="text-[32px] font-[700]">{guide.title}</h1>
        <div className="text-[14px] text-textItemBlur">
          By {BRAND.name}. Updated <Day date={guide.updated} />.
        </div>
      </div>
      <div
        className={words}
        dangerouslySetInnerHTML={{ __html: guideWords(guide) }}
      />
    </article>
    <nav className="flex flex-col gap-[8px]">
      <h2 className="text-[20px] font-[600]">More guides</h2>
      <ul className="flex flex-col text-[15px]">
        {shownGuides()
          .filter((other) => other.slug !== guide.slug)
          .map((other) => (
            <li key={other.slug}>
              <Link className={footerLink} href={guidePath(other.slug)}>
                {other.title}
              </Link>
            </li>
          ))}
        <li>
          <Link className={footerLink} href={GUIDES_PATH}>
            All guides
          </Link>
        </li>
      </ul>
    </nav>
  </PublicFrame>
);

export const GuidesIndex: FC = () => (
  <PublicFrame>
    <div className="flex flex-col gap-[4px]">
      <h1 className="text-[32px] font-[700]">Guides</h1>
      <div className="text-[15px] leading-[1.6] text-textItemBlur">
        Plain answers to common questions about posting and scheduling on
        social media.
      </div>
    </div>
    <ul className="flex flex-col gap-[24px]">
      {shownGuides().map((guide) => (
        <li key={guide.slug} className="flex flex-col gap-[4px]">
          <h2 className="text-[20px] font-[600]">
            <Link className={footerLink} href={guidePath(guide.slug)}>
              {guide.title}
            </Link>
          </h2>
          <div className="text-[15px] leading-[1.6] text-textItemBlur">
            {guide.description}
          </div>
          <div className="text-[14px] text-textItemBlur">
            Updated <Day date={guide.updated} />
          </div>
        </li>
      ))}
    </ul>
  </PublicFrame>
);
