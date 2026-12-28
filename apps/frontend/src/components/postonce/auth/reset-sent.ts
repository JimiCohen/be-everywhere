import { RESET_LINK_MINUTES } from '@gitroom/nestjs-libraries/postonce/auth/reset-link';
import { TOO_MANY_ATTEMPTS } from '@gitroom/nestjs-libraries/postonce/auth/sign-in.limits';

/**
 * What the password page says after the server took the request (D-198). The same words for every
 * address, so the page does not tell who has an account. Only an account that signs in with a
 * password gets a link, so the sentence says so.
 */
export const RESET_SENT = `If this address has an account that signs in with a password, we've sent it a link to reset the password. It works for ${RESET_LINK_MINUTES} minutes.`;

/**
 * What it says when the server did not take the request or no answer came back. It does not say that
 * nothing was sent: with a lost answer the page cannot know.
 */
export const RESET_NOT_ASKED = 'That did not work. Try again in a moment.';

/**
 * What the page does with the server's answer: "sent" only after the server took the request.
 * `status` is null when the request itself failed.
 */
export const afterResetRequest = (status: number | null): { sent: boolean; error: string | null } => {
  if (status === 429) return { sent: false, error: TOO_MANY_ATTEMPTS };
  if (status === null || status < 200 || status > 299) return { sent: false, error: RESET_NOT_ASKED };
  return { sent: true, error: null };
};
