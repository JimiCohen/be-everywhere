// The services the backend's EmailService knows; any other value sends nothing
const SERVICES = ['resend', 'nodemailer', 'ses'];

/**
 * Whether this site can send email at all: the same settings the backend's
 * EmailService needs before it sends anything. Without them it skips the send
 * silently, so the password page must not say that an email is on its way (D-160).
 */
export const emailReady = (env: Record<string, string | undefined>): boolean =>
  SERVICES.includes(env.EMAIL_PROVIDER || '') &&
  !!env.EMAIL_FROM_ADDRESS &&
  !!env.EMAIL_FROM_NAME;
