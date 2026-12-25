export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { ReviewAskLink } from '@gitroom/frontend/components/launches/review.ask.link';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export const metadata: Metadata = {
  title: `${BRAND.name} Review`,
  description: '',
};

export default async function Page(props: {
  params: Promise<{
    action: string;
  }>;
}) {
  const { action } = await props.params;
  return <ReviewAskLink action={action} />;
}
