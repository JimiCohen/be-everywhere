'use client';

import { FC, useEffect } from 'react';

import { INVITE_KEPT as KEPT, INVITE_MARK as MARK } from './invitation-code.script';

/** The code after "#invite=", or null. */
export const codeFromHash = (hash: string): string | null => {
  if (!hash.startsWith(MARK)) return null;
  const code = hash.slice(MARK.length);
  return /^[A-Za-z0-9_-]{20,128}$/.test(code) ? code : null;
};

/** The code this tab arrived with, for the sign-up request. */
export const heldInvitationCode = (): string | undefined => {
  try {
    return window.sessionStorage.getItem(KEPT) || undefined;
  } catch {
    return undefined;
  }
};

/**
 * Takes the invitation code out of the address bar as soon as the page loads (D-196): it is kept for
 * this tab only, so it is not in the history, in a copied address or in a later Referer.
 */
export const InvitationCode: FC = () => {
  useEffect(() => {
    // a full page load is handled by the script in <head> before anything else runs; this is for a
    // link opened in a tab that already shows this page, where nothing loads again
    const take = () => {
      if (!window.location.hash.startsWith(MARK)) return;
      const code = codeFromHash(window.location.hash);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      if (!code) return;
      try {
        window.sessionStorage.setItem(KEPT, code);
      } catch {
        // without storage the sign-up is refused like any other without a code
      }
    };
    take();
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, []);
  return null;
};
