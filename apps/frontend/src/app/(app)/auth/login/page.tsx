export const dynamic = 'force-dynamic';
import { Login } from '@gitroom/frontend/components/auth/login';
import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
import { registrationOpen } from '@gitroom/frontend/components/postonce/auth/can-register';
export const metadata: Metadata = {
  title: `${BRAND.name} Login`,
  description: '',
};
export default async function Auth() {
  // PostOnce (D-095): no sign-up link while registration is closed
  const canRegister = await registrationOpen(process.env, async () => (await internalFetch('/auth/can-register')).json());
  return <Login canRegister={canRegister} />;
}
