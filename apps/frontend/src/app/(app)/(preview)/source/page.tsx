import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { SourceContent } from '@gitroom/frontend/components/postonce/legal/source.content';

// Always on: the licence asks for it, whatever POSTONCE_LEGAL_PAGES says (D-178).
// Read on every request, because that setting decides what its footer links to
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: `${BRAND.name} source code`,
  description: `How to get the source code of ${BRAND.name}.`,
};

export default function SourcePage() {
  return <SourceContent />;
}
