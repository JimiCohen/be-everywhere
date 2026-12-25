export const dynamic = 'force-dynamic';
import { LaunchesComponent } from '@gitroom/frontend/components/launches/launches.component';
import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
export const metadata: Metadata = {
  title: `${BRAND.name} Calendar`,
  description: '',
};
export default async function Index() {
  return <LaunchesComponent />;
}
