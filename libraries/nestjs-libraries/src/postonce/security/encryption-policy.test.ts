import { describe, expect, it } from 'vitest';
import { resolveEncryptionProvider } from './encryption-policy';

describe('AR-3.1 tokens are encrypted at rest by default', () => {
  it('AR-3.1 uses the local AES-256-GCM provider when none is configured', () => {
    expect(resolveEncryptionProvider({})).toBe('local');
    expect(resolveEncryptionProvider({ ENCRYPTION_PROVIDER: '' })).toBe('local');
  });

  it('AR-3.1 keeps an explicitly configured provider', () => {
    expect(resolveEncryptionProvider({ ENCRYPTION_PROVIDER: 'aws-kms' })).toBe('aws-kms');
  });

  it('AR-3.1 stores tokens in plain text only with an explicit opt-out', () => {
    expect(resolveEncryptionProvider({ POSTONCE_ALLOW_PLAINTEXT_TOKENS: 'true' })).toBe('');
    expect(resolveEncryptionProvider({ POSTONCE_ALLOW_PLAINTEXT_TOKENS: 'yes' })).toBe('local');
  });
});
