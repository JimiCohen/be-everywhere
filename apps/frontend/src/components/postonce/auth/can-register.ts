import { invitationsOn } from '@gitroom/nestjs-libraries/postonce/auth/invitations';
import { mailReady } from '@gitroom/nestjs-libraries/postonce/auth/mail-ready';

/**
 * Whether a page offers "Sign up": the landing page, the login page and /auth itself.
 * DISABLE_REGISTRATION, then the backend's /auth/can-register answer. Where nginx holds
 * a second lock (POSTONCE_REGISTRATION_LOCK=nginx, set in fly.toml beside the lock itself),
 * that one must be open too: nginx refuses the register API unless
 * POSTONCE_OPEN_REGISTRATION=true, and offering sign-up then would end in its 403 page (D-156).
 */
export async function registrationOpen(
  env: Record<string, string | undefined>,
  ask: () => Promise<{ register?: boolean }>
): Promise<boolean> {
  if (env.POSTONCE_REGISTRATION_LOCK === 'nginx' && env.POSTONCE_OPEN_REGISTRATION !== 'true') return false;
  // D-197: sign-up opened here is shut again by the server while the site cannot send email, so ask it
  const noMail = env.POSTONCE_OPEN_REGISTRATION === 'true' && !mailReady(env);
  if (env.DISABLE_REGISTRATION !== 'true' && !noMail) return true;
  try {
    return !!(await ask()).register;
  } catch {
    return false;
  }
}

/**
 * Whether /auth shows the sign-up form to someone holding an invitation (D-192), while every
 * other page keeps saying that accounts are not open. True only when sign-up is closed, a list
 * exists, and nginx would let the request through. The list itself never leaves the server.
 */
export function invitationOnly(env: Record<string, string | undefined>): boolean {
  // the app itself takes no invitation until the owner has opened sign-up for invited people
  if (env.POSTONCE_OPEN_REGISTRATION !== 'true') return false;
  // D-197: nor while the site cannot send email, when the server refuses every invitation
  return env.DISABLE_REGISTRATION === 'true' && invitationsOn(env) && mailReady(env);
}
