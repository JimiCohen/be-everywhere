import { LifetimeDeal } from '@gitroom/frontend/components/billing/lifetime.deal';
export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
export const metadata: Metadata = {
  title: `${BRAND.name} Lifetime deal`,
  description: '',
};
export default async function Page() {
  return <LifetimeDeal />;
}
