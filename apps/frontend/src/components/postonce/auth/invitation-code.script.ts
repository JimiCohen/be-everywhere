/** After "#": a browser sends this part of an address to no server (D-196). */
export const INVITE_MARK = '#invite=';
/** Where the code is kept for this tab. */
export const INVITE_KEPT = 'postonce-invitation-code';

/**
 * Given to Next as a "beforeInteractive" script: Next runs those in order before it loads any module of the
 * app and before it starts the page (next/dist/client/app-bootstrap.js). Every analytics script on the page
 * is loaded by the started app (a React effect or an "afterInteractive" script), so none exists yet. It
 * keeps the invitation code for this tab and takes it out of the address.
 */
export const INVITE_STRIP_SCRIPT = `(function(){try{var h=location.hash;if(h.indexOf(${JSON.stringify(INVITE_MARK)})!==0)return;var c=h.slice(${INVITE_MARK.length});history.replaceState(null,'',location.pathname+location.search);if(/^[A-Za-z0-9_-]{20,128}$/.test(c))sessionStorage.setItem(${JSON.stringify(INVITE_KEPT)},c);}catch(e){}})();`;
