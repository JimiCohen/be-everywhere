type Env = Record<string, string | undefined>;

/**
 * The mail services the backend's EmailService knows, each with the settings it cannot send without (D-197).
 * Fewer than the names a provider warns about at start: a mail server on its default port, without
 * encryption settings or without a sign-in, sends, and so does SES with the region AWS itself sets.
 * A setting in an inner list can be given under any of its names.
 */
export const MAIL_SERVICES: Record<string, (env: Env) => readonly (readonly string[])[]> = {
  resend: () => [['RESEND_API_KEY']],
  // a user name without its password signs in nowhere
  nodemailer: (env) => [['EMAIL_HOST'], ...(env.EMAIL_USER ? [['EMAIL_PASS']] : [])],
  // SES signs with its own key pair only when one is given; half a pair sends nothing
  ses: (env) => [['SES_REGION', 'AWS_REGION'], ...(env.SES_ACCESS_KEY ? [['SES_SECRET_ACCESS_KEY']] : [])],
};

/** The settings every service needs: without a sender the backend skips the send. */
export const MAIL_SENDER = ['EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME'] as const;

/** The names of the settings that are still missing before this site can send email; empty when it can. */
export const mailMissing = (env: Env): string[] => {
  const service = MAIL_SERVICES[env.EMAIL_PROVIDER || ''];
  if (!service) return ['EMAIL_PROVIDER'];
  return [...service(env), ...MAIL_SENDER.map((key) => [key])]
    .filter((names) => !names.some((key) => env[key]))
    .map((names) => names[0]);
};

/**
 * Whether this site can send email at all. The password page shows its form only then (D-160), an
 * invitation is only accepted then, and the server sends nothing otherwise (D-197): nobody gets an
 * account they cannot get back into, and half the settings never count as email.
 */
export const mailReady = (env: Env): boolean => mailMissing(env).length === 0;

/**
 * What the log keeps of an email that could not be sent (D-198): what the mail service said, with every
 * address taken out. A mail service names the recipient it refused.
 */
export const mailFailure = (err: unknown): string =>
  String((err as { message?: unknown } | null)?.message ?? err)
    // cut first: the search below is slow on a very long text without an address
    .slice(0, 2000)
    // an apostrophe is part of an address (o'neil@), and a service may write @ as %40
    .replace(/[^\s<>",;:()]+(?:@|%40)[^\s<>",;:()]+/gi, '[address]')
    .slice(0, 300);

