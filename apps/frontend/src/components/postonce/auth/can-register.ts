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
  if (env.DISABLE_REGISTRATION !== 'true') return true;
  try {
    return !!(await ask()).register;
  } catch {
    return false;
  }
}
