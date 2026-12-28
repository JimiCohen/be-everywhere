import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
export const dynamic = 'force-dynamic';
import { Register } from '@gitroom/frontend/components/auth/register';
import { Metadata } from 'next';
import Link from 'next/link';
import { getT } from '@gitroom/react/translation/get.translation.service.backend';
import { LoginWithOidc } from '@gitroom/frontend/components/auth/login.with.oidc';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { InvitationCode } from '@gitroom/frontend/components/postonce/auth/invitation-code';
import { invitationOnly, registrationOpen } from '@gitroom/frontend/components/postonce/auth/can-register';
export const metadata: Metadata = {
  // PostOnce (D-197): sign-up is by invitation or shut, so the tab only names the site
  title: BRAND.name,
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
    // PostOnce (D-192): someone holding an invitation gets the form, and the server checks the address
    if (invitationOnly(process.env)) {
      return (
        <div className="flex flex-col flex-1">
          <div className="text-sm text-textColor mb-[12px]">
            {t(
              'sign_up_by_invitation',
              'Sign-up is by invitation. Open the link you were sent and use the address it was sent to.'
            )}
          </div>
          <InvitationCode />
          <Register />
        </div>
      );
    }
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
