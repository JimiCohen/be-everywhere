import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const variables = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));

vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => variables.current,
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('next/dynamic', () => ({ default: () => () => <b>wallet</b> }));
vi.mock('@gitroom/frontend/components/auth/providers/github.provider', () => ({
  GithubProvider: () => <b>github</b>,
}));
vi.mock('@gitroom/frontend/components/auth/providers/google.provider', () => ({
  GoogleProvider: () => <b>google</b>,
}));
vi.mock('@gitroom/frontend/components/auth/providers/oauth.provider', () => ({
  OauthProvider: () => <b>generic</b>,
}));
vi.mock('@gitroom/frontend/components/auth/providers/apple.provider', () => ({
  AppleProvider: () => <b>apple</b>,
}));
vi.mock('@gitroom/frontend/components/auth/providers/farcaster.provider', () => ({
  FarcasterProvider: () => <b>farcaster</b>,
}));
vi.mock(
  '@gitroom/frontend/components/auth/providers/placeholder/wallet.ui.provider',
  () => ({ WalletUiProvider: (): null => null })
);

import { SocialLoginButtons } from './social.login.buttons';

const render = () =>
  renderToStaticMarkup(<SocialLoginButtons heading={<i>Continue With</i>} />);

describe('D-061 sign-in page shows only configured social buttons', () => {
  beforeEach(() => {
    variables.current = { isGeneral: true, genericOauth: false };
  });

  it('D-061 renders nothing, not even the heading or divider, with no provider configured', () => {
    variables.current.loginProviders = [];
    expect(render()).toBe('');
    delete variables.current.loginProviders;
    expect(render()).toBe('');
  });

  it('D-061 renders only the Google button when only Google is configured', () => {
    variables.current.loginProviders = ['GOOGLE'];
    const html = render();
    expect(html).toContain('google');
    expect(html).toContain('Continue With');
    expect(html).toContain('or');
    expect(html).not.toMatch(/github|apple|farcaster|wallet|generic/);
  });
});
