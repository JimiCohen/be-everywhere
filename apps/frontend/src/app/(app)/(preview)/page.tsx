import { Metadata } from 'next';
import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { captionAiProven } from '@gitroom/nestjs-libraries/postonce/captions/llm/openrouter.client';
import { landingPlatforms } from '@gitroom/nestjs-libraries/postonce/publishing/live-platforms';
import { registrationOpen } from '@gitroom/frontend/components/postonce/auth/can-register';
import { legalPagesState } from '@gitroom/frontend/components/postonce/legal/legal.page';
import { guidesOn } from '@gitroom/frontend/components/postonce/guides/guides';
import {
  LANDING_DESCRIPTION,
  LANDING_TITLE,
  LandingPage,
} from '@gitroom/frontend/components/postonce/landing/landing.page';

// The landing page (D-150). proxy.ts lets a signed-out visitor through to it
// and sends a signed-in one on to the app.
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  metadataBase: new URL(BRAND.url),
  title: LANDING_TITLE,
  description: LANDING_DESCRIPTION,
  alternates: { canonical: '/' },
  // what a link to the site shows when it is shared (D-155)
  openGraph: {
    type: 'website',
    url: '/',
    siteName: BRAND.name,
    title: LANDING_TITLE,
    description: LANDING_DESCRIPTION,
    images: [
      { url: BRAND.shareImage, width: 1200, height: 630, alt: BRAND.tagline },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: LANDING_TITLE,
    description: LANDING_DESCRIPTION,
    images: [BRAND.shareImage],
  },
};

export default async function Landing() {
  // the same answer the sign-in pages use (D-095), so the page never offers a closed door
  const canRegister = await registrationOpen(process.env, async () =>
    (await internalFetch('/auth/can-register')).json()
  );
  return (
    <LandingPage
      canRegister={canRegister}
      platforms={landingPlatforms()}
      drafts={captionAiProven(process.env)}
      legalLinks={legalPagesState() === 'on'}
      guides={guidesOn()}
    />
  );
}
