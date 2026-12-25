import { notFound } from 'next/navigation';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import {
  legalMetadata,
  legalPagesOn,
} from '@gitroom/frontend/components/postonce/legal/legal.page';
import { PrivacyContent } from '@gitroom/frontend/components/postonce/legal/privacy.content';

// Off until the owner approves the wording (D-062): POSTONCE_LEGAL_PAGES=true turns it on,
// =draft shows it marked as a draft (D-154).
export const dynamic = 'force-dynamic';
export function generateMetadata() {
  return legalMetadata(
    `${BRAND.name} Privacy Policy`,
    `How ${BRAND.name} collects, uses and deletes your data.`
  );
}

export default function PrivacyPage() {
  if (!legalPagesOn()) notFound();
  return <PrivacyContent />;
}
