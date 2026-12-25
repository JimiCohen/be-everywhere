import { HttpException, HttpStatus } from '@nestjs/common';

// A platform is offered in the add-channel screen only when the server holds
// the app credentials its provider needs (D-063). Without them the platform's
// sign-in page fails with "client_id is invalid 'undefined'", a broken path a
// user can reach. Each provider lists the variable names in `requiredEnv`;
// only names ever leave the server, never values.

type Env = Record<string, string | undefined>;

type ProviderWithEnv = {
  name: string;
  requiredEnv?: () => string[];
};

export const missingProviderEnv = (
  provider: ProviderWithEnv,
  env: Env = process.env
): string[] =>
  (provider.requiredEnv?.() || []).filter((name) => !env[name]?.trim());

export const isProviderConfigured = (
  provider: ProviderWithEnv,
  env: Env = process.env
) => missingProviderEnv(provider, env).length === 0;

export const assertProviderConfigured = (
  provider: ProviderWithEnv,
  env: Env = process.env
) => {
  const missing = missingProviderEnv(provider, env);
  if (missing.length) {
    const text = `${provider.name} is not set up on this server yet. Missing: ${missing.join(', ')}`;
    // `msg` is what the dashboard reads, `message` what error.message (the
    // agent's connect tool) gets.
    throw new HttpException(
      { msg: text, message: text },
      HttpStatus.BAD_REQUEST
    );
  }
};
