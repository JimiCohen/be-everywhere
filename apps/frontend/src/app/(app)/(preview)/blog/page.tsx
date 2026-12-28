import { notFound } from 'next/navigation';
import {
  guidesMetadata,
  guidesOn,
} from '@gitroom/frontend/components/postonce/guides/guides';
import { GuidesIndex } from '@gitroom/frontend/components/postonce/guides/guides.page';

// Off until the owner says the guides may be public (D-188):
// POSTONCE_GUIDES=true turns them on, read on every request.
export const dynamic = 'force-dynamic';
export function generateMetadata() {
  return guidesOn() ? guidesMetadata() : {};
}

export default function GuidesIndexPage() {
  if (!guidesOn()) notFound();
  return <GuidesIndex />;
}
