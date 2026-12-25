export const dynamic = 'force-dynamic';
import { Forgot } from '@gitroom/frontend/components/auth/forgot';
import { emailReady } from '@gitroom/frontend/components/postonce/auth/email-ready';
import { NoPasswordReset } from '@gitroom/frontend/components/postonce/auth/no-reset';
import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
export const metadata: Metadata = {
  title: `${BRAND.name} Forgot Password`,
  description: '',
};
export default async function Auth() {
  return emailReady(process.env) ? <Forgot /> : <NoPasswordReset />;
}
