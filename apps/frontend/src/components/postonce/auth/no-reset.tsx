import { FC } from 'react';
import Link from 'next/link';

// Shown in place of the password reset form while the site cannot send email (D-160)
export const NoPasswordReset: FC = () => (
  <div className="flex flex-1 flex-col gap-[16px]">
    <h1 className="text-3xl font-bold text-start">Forgot Password</h1>
    <p className="text-[15px] leading-[1.6]">
      This site cannot send email yet, so it cannot send you a link to reset
      your password. Ask the person who runs this site to help you back in.
    </p>
    <p className="text-sm">
      <Link href="/auth/login" className="underline min-h-[44px] inline-flex items-center">
        Go back to login
      </Link>
    </p>
  </div>
);
