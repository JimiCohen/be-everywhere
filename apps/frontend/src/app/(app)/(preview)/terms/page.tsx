import { notFound } from 'next/navigation';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import {
  legalMetadata,
  legalPagesOn,
} from '@gitroom/frontend/components/postonce/legal/legal.page';
import { TermsContent } from '@gitroom/frontend/components/postonce/legal/terms.content';

// Off until the owner approves the wording (D-062): POSTONCE_LEGAL_PAGES=true turns it on,
// =draft shows it marked as a draft (D-154).
export const dynamic = 'force-dynamic';
export function generateMetadata() {
  return legalMetadata(
    `${BRAND.name} Terms of Service`,
    `The terms for using ${BRAND.name}.`
  );
}

export default function TermsPage() {
  if (!legalPagesOn()) notFound();
  return <TermsContent />;
}
