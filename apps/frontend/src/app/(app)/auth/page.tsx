import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
export const dynamic = 'force-dynamic';
import { Register } from '@gitroom/frontend/components/auth/register';
import { Metadata } from 'next';
import Link from 'next/link';
import { getT } from '@gitroom/react/translation/get.translation.service.backend';
import { LoginWithOidc } from '@gitroom/frontend/components/auth/login.with.oidc';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { registrationOpen } from '@gitroom/frontend/components/postonce/auth/can-register';
export const metadata: Metadata = {
  title: `${BRAND.name} Register`,
  description: '',
};
export default async function Auth(params: {searchParams: Promise<{provider: string}>}) {
  const t = await getT();
  // PostOnce (D-156): the answer the landing and login pages use, nginx lock included
  if (
    !(await registrationOpen(process.env, async () =>
      (await internalFetch('/auth/can-register')).json()
    ))
  ) {
    if (!(await params?.searchParams)?.provider) {
      return (
        <>
          <LoginWithOidc />
          <div className="text-center">
            {t('registration_is_disabled', 'Registration is disabled')}
            <br />
            <Link className="underline hover:font-bold" href="/auth/login">
              {t('login_instead', 'Login instead')}
            </Link>
          </div>
        </>
      );
    }
  }
  return <Register />;
}
