/**
 * AR-3.1: OAuth tokens are encrypted at rest by default. Upstream Postiz stores them in plain
 * text when ENCRYPTION_PROVIDER is unset; PostOnce defaults to the local AES-256-GCM provider.
 * With no valid ENCRYPTION_KEY the EncryptionService then refuses to start (key must be 32 bytes).
 * Plain text needs the explicit opt-out POSTONCE_ALLOW_PLAINTEXT_TOKENS=true.
 */
export function resolveEncryptionProvider(env: Record<string, string | undefined>): string {
  if (env.ENCRYPTION_PROVIDER) return env.ENCRYPTION_PROVIDER;
  return env.POSTONCE_ALLOW_PLAINTEXT_TOKENS === 'true' ? '' : 'local';
}
