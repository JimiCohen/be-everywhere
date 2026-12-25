import type { MetadataRoute } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { APP_SECTIONS } from '@gitroom/frontend/components/postonce/landing/public-site';

// robots.txt (D-152). Search engines may read the landing page and, once they
// are public, privacy and terms. The app, the sign-in pages and the API are
// not for them. A section is closed as the page itself (`$` ends the match)
// and from its slash on, never as a bare prefix, which would shut out
// /privacy along with /p. Shared previews (/p/) and uploads stay open: link
// cards and the platforms that fetch a picture by its address obey this file.
const SHARED_PREVIEWS = 'p';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/api/',
        ...APP_SECTIONS.filter((section) => section !== SHARED_PREVIEWS).flatMap(
          (section) => [`/${section}$`, `/${section}/`]
        ),
      ],
    },
    sitemap: `${BRAND.url}/sitemap.xml`,
  };
}
