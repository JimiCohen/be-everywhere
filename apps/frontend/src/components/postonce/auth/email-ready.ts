import { mailReady } from '@gitroom/nestjs-libraries/postonce/auth/mail-ready';

/**
 * Whether this site can send email at all: the same settings the backend's
 * EmailService needs before it sends anything. Without them it skips the send
 * silently, so the password page must not say that an email is on its way (D-160).
 * One rule for the page and the server (D-197).
 */
export const emailReady = mailReady;
