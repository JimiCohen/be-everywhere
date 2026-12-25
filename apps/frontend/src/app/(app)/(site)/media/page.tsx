import { MediaLayoutComponent } from '@gitroom/frontend/components/new-layout/layout.media.component';
import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export const metadata: Metadata = {
  title: `${BRAND.name} Media`,
  description: '',
};

export default async function Page() {
  return <MediaLayoutComponent />
}
