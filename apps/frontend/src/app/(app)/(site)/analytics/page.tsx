export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { PlatformAnalytics } from '@gitroom/frontend/components/platform-analytics/platform.analytics';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
export const metadata: Metadata = {
  title: `${BRAND.name} Analytics`,
  description: '',
};
export default async function Index() {
  return <PlatformAnalytics />;
}
