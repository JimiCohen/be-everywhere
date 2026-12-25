import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { HttpException } from '@nestjs/common';
import {
  assertProviderConfigured,
  isProviderConfigured,
  missingProviderEnv,
} from './provider-env';

const linkedin = {
  name: 'LinkedIn',
  requiredEnv: () => ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
};

describe('D-063 add-channel shows only providers the server can connect', () => {
  it('D-063: a provider is not configured while any required variable is blank', () => {
    expect(missingProviderEnv(linkedin, {})).toEqual([
      'LINKEDIN_CLIENT_ID',
      'LINKEDIN_CLIENT_SECRET',
    ]);
    expect(
      missingProviderEnv(linkedin, {
        LINKEDIN_CLIENT_ID: 'id',
        LINKEDIN_CLIENT_SECRET: '  ',
      })
    ).toEqual(['LINKEDIN_CLIENT_SECRET']);
    expect(
      isProviderConfigured(linkedin, {
        LINKEDIN_CLIENT_ID: 'id',
        LINKEDIN_CLIENT_SECRET: 'secret',
      })
    ).toBe(true);
  });

  it('D-063: a provider that needs no server variables is always configured', () => {
    expect(isProviderConfigured({ name: 'Bluesky' }, {})).toBe(true);
  });

  it('D-063: the connect guard answers 400 with variable names, never values', () => {
    const env = { LINKEDIN_CLIENT_ID: 'id-value-123' };
    let error: unknown;
    try {
      assertProviderConfigured(linkedin, env);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    expect(http.getStatus()).toBe(400);
    const body = JSON.stringify(http.getResponse());
    expect(body).toContain('LinkedIn is not set up on this server yet');
    expect(body).toContain('LINKEDIN_CLIENT_SECRET');
    expect(body).not.toContain('LINKEDIN_CLIENT_ID');
    expect(body).not.toContain('id-value-123');
    // the agent's connect tool reports error.message
    expect(http.message).toContain('LinkedIn is not set up on this server yet');
  });

  it('D-063: the guard lets a configured provider through', () => {
    expect(() =>
      assertProviderConfigured(linkedin, {
        LINKEDIN_CLIENT_ID: 'id',
        LINKEDIN_CLIENT_SECRET: 'secret',
      })
    ).not.toThrow();
  });

  it('D-063: every provider that reads an OAuth app id or secret declares requiredEnv', () => {
    const dir = join(__dirname, '..', '..', 'integrations', 'social');
    const appCredential =
      /process\.env\.[A-Z0-9_]*(CLIENT_ID|CLIENT_SECRET|APP_ID|APP_SECRET|_SECRET|_TOKEN|API_KEY|_ID)\b/;
    const undeclared = readdirSync(dir)
      .filter((file) => file.endsWith('.provider.ts'))
      // Not in the add-channel list (commented out upstream).
      .filter((file) => file !== 'mastodon.custom.provider.ts')
      .filter((file) => {
        const source = readFileSync(join(dir, file), 'utf8');
        // A subclass of another provider inherits it unless it declares its own.
        const inherits = /extends (?!SocialAbstract)\w+Provider\b/.test(source);
        return (
          appCredential.test(source) &&
          !inherits &&
          !source.includes('requiredEnv')
        );
      });
    expect(undeclared).toEqual([]);
  });

  it('D-063: every app credential a provider reads is in its requiredEnv', () => {
    const dir = join(__dirname, '..', '..', 'integrations', 'social');
    // Read but not needed to connect: defaults, feature flags, shared server
    // settings, or (Dribbble) an upstream refresh bug that reads Pinterest's.
    const optional = new Set([
      'FRONTEND_URL',
      'NEXT_PUBLIC_BACKEND_URL',
      'NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY',
      'STORAGE_PROVIDER',
      'DISABLE_SSRF_PROTECTION',
      'DISABLE_X_ANALYTICS',
      'STRIP_LINKS_FROM_X_POSTS',
      'X_URL',
      'X_OAUTH_VERSION',
      'MASTODON_URL',
      'MEWE_HOST',
      'AUTOMATIONS_VERIFY_TOKEN',
      'NEYNAR_CLIENT_ID',
      'NEYNAR_SPONSOR_SIGNERS',
    ]);
    const exceptions: Record<string, string[]> = {
      'dribbble.provider.ts': ['PINTEREST_CLIENT_ID', 'PINTEREST_CLIENT_SECRET'],
    };
    const undeclared = readdirSync(dir)
      .filter((file) => file.endsWith('.provider.ts'))
      .filter((file) => file !== 'mastodon.custom.provider.ts')
      .flatMap((file) => {
        const source = readFileSync(join(dir, file), 'utf8');
        const declaredBlock =
          source.match(/requiredEnv = \(\) =>[\s\S]*?;\n/)?.[0] || '';
        const read = [
          ...new Set(
            [...source.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1])
          ),
        ];
        return read
          .filter((name) => !optional.has(name))
          .filter((name) => !(exceptions[file] || []).includes(name))
          .filter((name) => !declaredBlock.includes(`'${name}'`))
          .map((name) => `${file}: ${name}`);
      });
    expect(undeclared).toEqual([]);
  });
});

describe('D-157 LinkedIn Page is offered only with its own app keys', () => {
  const source = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      'integrations',
      'social',
      'linkedin.page.provider.ts'
    ),
    'utf8'
  );

  it('D-157: the page provider declares the page app keys', () => {
    expect(source).toMatch(
      /override requiredEnv = \(\) => \[\s*'LINKEDIN_PAGE_CLIENT_ID',\s*'LINKEDIN_PAGE_CLIENT_SECRET',?\s*\];/
    );
  });

  it('D-157: the page provider never sends the personal app keys to LinkedIn', () => {
    expect(source).not.toMatch(/process\.env\.LINKEDIN_CLIENT_(ID|SECRET)/);
  });

  it('D-157: the key sync copies the page app keys too', () => {
    const script = readFileSync(
      join(__dirname, '..', '..', '..', '..', '..', 'scripts', 'postonce-sync-fly-secrets.sh'),
      'utf8'
    );
    expect(script).toContain('LINKEDIN_PAGE_CLIENT_ID LINKEDIN_PAGE_CLIENT_SECRET');
  });
});
