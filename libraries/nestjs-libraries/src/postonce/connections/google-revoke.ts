/**
 * Ends the app's grant at Google (D-204): developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke, read
 * 2026-12-30. Google takes either token and ends the other with it. The refresh token goes first: an access token that
 * ran out may be refused. The token travels in the body, never in the address, and no error names it.
 */
export async function revokeGoogleGrant({ token, refreshToken }: { token: string; refreshToken?: string | null }) {
  const response = await fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ token: refreshToken || token }),
  });
  if (!response.ok) throw new Error(`Google answered ${response.status} to the revoke call`);
}
