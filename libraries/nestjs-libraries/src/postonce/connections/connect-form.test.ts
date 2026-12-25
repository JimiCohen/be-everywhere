import { readFileSync } from 'fs';
import { resolve } from 'path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Loaded by name: upstream files are outside the strict PostOnce type check
const bluesky = async () => {
  const path = '../../integrations/social/bluesky.provider';
  return new (await import(/* @vite-ignore */ path)).BlueskyProvider() as {
    toolTip: string;
    customFields: () => Promise<{ key: string; label: string; type: string; hint?: string }[]>;
  };
};

describe('D-160 connecting Bluesky asks for an app password', () => {
  let provider: Awaited<ReturnType<typeof bluesky>>;
  // the provider pulls in the whole Bluesky client: slow on a loaded machine
  beforeAll(async () => {
    provider = await bluesky();
  }, 60000);

  it('D-160 the form names what to type: a handle or email, and an app password', async () => {
    const fields = await provider.customFields();
    const label = (key: string) => fields.find((f) => f.key === key)?.label;
    expect(label('identifier')).toBe('Handle or email');
    expect(label('password')).toBe('App password');
    expect(fields.find((f) => f.key === 'password')?.hint).toMatch(/Settings, Privacy and security, App passwords/);
    // the keys the provider reads are unchanged
    expect(fields.map((f) => f.key)).toEqual(['service', 'identifier', 'password']);
  });

  it('D-160 the hint says where an app password is made, and never tells anyone to switch two-factor off', async () => {
    const { toolTip } = provider;
    expect(toolTip).toMatch(/app password, not your main Bluesky password/);
    expect(toolTip).toMatch(/Settings, Privacy and security, App passwords/);
    expect(toolTip).not.toMatch(/disable|turn off|switch off|two-factor/i);
    expect(toolTip).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('D-160 connecting Mastodon says which server works', () => {
  it('D-160 the notice names the one server this site has app keys for', async () => {
    const path = '../../integrations/social/mastodon.provider';
    const { MastodonProvider } = await import(/* @vite-ignore */ path);
    vi.stubEnv('MASTODON_URL', 'https://social.example/');
    expect(new MastodonProvider().toolTip).toBe('Works with accounts on social.example only, for now.');
    vi.stubEnv('MASTODON_URL', '');
    expect(new MastodonProvider().toolTip).toBe('Works with accounts on mastodon.social only, for now.');
    vi.unstubAllEnvs();
  }, 60000);
});

describe('D-160 Schedule with no channel says where to add one', () => {
  it('D-160 the message carries a link to the page with Add Channel', () => {
    const root = resolve(__dirname, '../../../../..');
    const screen = readFileSync(resolve(root, 'apps/frontend/src/components/postonce/schedule/schedule.component.tsx'), 'utf8');
    const at = screen.indexOf('Connect a channel first.');
    expect(at).toBeGreaterThan(-1);
    expect(screen.slice(at, at + 220)).toContain('<Link href="/launches"');
  });
});
