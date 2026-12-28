import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  findGuide,
  guideMetadata,
} from '@gitroom/frontend/components/postonce/guides/guides';
import { GuidePage } from '@gitroom/frontend/components/postonce/guides/guides.page';

// One guide (D-188). Off, held or unknown answers not found.
export const dynamic = 'force-dynamic';
export async function generateMetadata(props: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const guide = findGuide((await props.params).slug);
  return guide ? guideMetadata(guide) : {};
}

export default async function GuideRoute(props: {
  params: Promise<{ slug: string }>;
}) {
  const guide = findGuide((await props.params).slug);
  if (!guide) notFound();
  return <GuidePage guide={guide} />;
}
