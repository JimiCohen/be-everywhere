export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { Activate } from '@gitroom/frontend/components/auth/activate';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
export const metadata: Metadata = {
  title: `${BRAND.name} - Activate your account`,
  description: '',
};
export default async function Auth() {
  return <Activate />;
}
