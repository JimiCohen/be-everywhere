'use client';

import { ComponentType, FC, ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { GithubProvider } from '@gitroom/frontend/components/auth/providers/github.provider';
import { GoogleProvider } from '@gitroom/frontend/components/auth/providers/google.provider';
import { OauthProvider } from '@gitroom/frontend/components/auth/providers/oauth.provider';
import { AppleProvider } from '@gitroom/frontend/components/auth/providers/apple.provider';
import { FarcasterProvider } from '@gitroom/frontend/components/auth/providers/farcaster.provider';
import { WalletUiProvider } from '@gitroom/frontend/components/auth/providers/placeholder/wallet.ui.provider';
import {
  LoginProvider,
  visibleLoginProviders,
} from '@gitroom/nestjs-libraries/postonce/auth/login.providers';

const WalletProvider = dynamic(
  () => import('@gitroom/frontend/components/auth/providers/wallet.provider'),
  {
    ssr: false,
    loading: () => <WalletUiProvider />,
  }
);

const BUTTONS: Record<LoginProvider, ComponentType> = {
  GITHUB: GithubProvider,
  GOOGLE: GoogleProvider,
  GENERIC: OauthProvider,
  APPLE: AppleProvider,
  FARCASTER: FarcasterProvider,
  WALLET: WalletProvider,
};

// Social sign-in for the login and register pages (D-061): only providers with
// a configured OAuth client get a button. With none, the "Continue With"
// heading and the "or" divider are left out too, so only email sign-in shows.
export const SocialLoginButtons: FC<{ heading?: ReactNode }> = ({
  heading,
}) => {
  const t = useT();
  const { isGeneral, genericOauth, loginProviders } = useVariables();
  const visible = visibleLoginProviders(
    isGeneral,
    genericOauth,
    loginProviders || []
  );
  if (!visible.length) {
    return null;
  }
  return (
    <>
      {heading}
      <div className="gap-[8px] flex [&>*]:flex-1">
        {visible.map((provider) => {
          const Button = BUTTONS[provider];
          return <Button key={provider} />;
        })}
      </div>
      <div className="h-[20px] mb-[24px] mt-[24px] relative">
        <div className="absolute w-full h-[1px] bg-fifth top-[50%] -translate-y-[50%]" />
        <div
          className={`absolute z-[1] justify-center items-center w-full start-0 -top-[4px] flex`}
        >
          <div className="px-[16px]">{t('or', 'or')}</div>
        </div>
      </div>
    </>
  );
};
