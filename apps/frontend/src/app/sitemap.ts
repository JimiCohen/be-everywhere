import type { MetadataRoute } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { legalPagesState } from '@gitroom/frontend/components/postonce/legal/legal.page';
import { INDEXED_PAGES } from '@gitroom/frontend/components/postonce/landing/public-site';
import { LANDING_UPDATED } from '@gitroom/frontend/components/postonce/landing/landing.page';
import {
  GUIDES_PATH,
  guidePath,
  guidesOn,
  guidesUpdated,
  shownGuides,
} from '@gitroom/frontend/components/postonce/guides/guides';

// Read on every request: privacy and terms are switched on by a runtime
// setting (D-062), which a sitemap built once would miss.
export const dynamic = 'force-dynamic';

// sitemap.xml (D-152): the landing page, plus privacy and terms once the
// owner has approved them. A draft is not listed.
// The landing page carries the day its words last changed (D-161), and so do
// the guides once they are on (D-188).
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: BRAND.url, lastModified: LANDING_UPDATED },
    ...(legalPagesState() === 'on'
      ? INDEXED_PAGES.map((page) => ({ url: `${BRAND.url}${page}` }))
      : []),
    ...(guidesOn()
      ? [
          { url: `${BRAND.url}${GUIDES_PATH}`, lastModified: guidesUpdated() },
          ...shownGuides().map((guide) => ({
            url: `${BRAND.url}${guidePath(guide.slug)}`,
            lastModified: guide.updated,
          })),
        ]
      : []),
  ];
}
