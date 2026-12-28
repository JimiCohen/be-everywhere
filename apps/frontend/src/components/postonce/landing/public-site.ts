/**
 * The site's front door (D-150): which addresses exist, who may see them and
 * which ones search engines should find. proxy.ts, robots.txt and the sitemap
 * read this one table, and a test compares it with the app folder, so a new
 * page cannot be added without saying which kind it is.
 */

/** Public pages meant to be found. The landing page at / always is. */
export const INDEXED_PAGES = ['/privacy', '/terms'] as const;

/**
 * Public whatever is switched on or off, and not listed in the sitemap: the
 * offer of the source code (D-178).
 */
export const OPEN_PAGES = ['/source'] as const;

/**
 * The guides (D-188): public and listed in the sitemap once POSTONCE_GUIDES
 * turns them on, not found until then.
 */
export const GUIDE_PAGES = ['/blog'] as const;

/**
 * Every other first path segment the app answers. A signed-out visitor who
 * asks for one is sent to sign-in, unless proxy.ts already let the address
 * through (shared previews, connect links, the sign-in pages themselves).
 */
export const APP_SECTIONS = [
  'admin',
  'agents',
  'analytics',
  'auth',
  'automations',
  'billing',
  'err',
  'integrations',
  'launches',
  'media',
  'modal',
  'oauth',
  'p',
  'plugs',
  'postonce',
  'provider',
  'review-ask',
  'settings',
  'third-party',
] as const;

// An invite link (org) or the answer of a sign-in provider: the visitor is on
// the way to sign-up and must not be stopped at the landing page.
const SIGN_UP_KEYS = ['org', 'code', 'state', 'provider'];

/**
 * What a signed-out visitor gets at an address proxy.ts has not already let
 * through. `invited` is the cookie an invite link leaves behind.
 */
export function signedOutVisit(pathname: string, query: URLSearchParams, invited: boolean): 'landing' | 'sign-in' | 'not-found' {
  if (pathname === '/') {
    return invited || SIGN_UP_KEYS.some((key) => query.has(key)) ? 'sign-in' : 'landing';
  }
  try {
    // decoded, as the router reads it: /%6Caunches is /launches
    const section = decodeURIComponent(pathname.split('/')[1]);
    return (APP_SECTIONS as readonly string[]).includes(section) ? 'sign-in' : 'not-found';
  } catch {
    return 'sign-in';
  }
}
