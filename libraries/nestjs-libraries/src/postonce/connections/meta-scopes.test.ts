import { afterEach, describe, expect, it, vi } from 'vitest';

// Loaded by name: upstream files are outside the strict PostOnce type check
const load = async (path: string) => import(/* @vite-ignore */ path);

const PLATFORMS = [
  ['facebook', 'FacebookProvider', ['business_management', 'pages_manage_posts', 'pages_read_engagement', 'pages_show_list']],
  ['instagram', 'InstagramProvider', ['business_management', 'instagram_basic', 'instagram_content_publish', 'pages_read_engagement', 'pages_show_list']],
  ['threads', 'ThreadsProvider', ['threads_basic', 'threads_content_publish']],
] as const;

describe('D-201 a Meta sign-in asks only for what publishing and reading back use', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(PLATFORMS)('%s', async (name, provider, wanted) => {
    vi.stubEnv('AUTOMATIONS_VERIFY_TOKEN', '');
    vi.stubEnv('POSTONCE_THREADS_INSIGHTS', undefined);
    const { [provider]: Provider } = await load(`../../integrations/social/${name}.provider`);
    const { url } = await new Provider().generateAuthUrl();
    expect(new URL(url).searchParams.get('scope')!.split(',').sort()).toEqual([...wanted]);
  }, 120000);

  it('D-233 the permission for Threads numbers is asked for only with the setting on, so a sign-in never hangs on it', async () => {
    const { ThreadsProvider } = await load('../../integrations/social/threads.provider');
    for (const [setting, asked] of [['', false], ['on', false], ['true', true]] as const) {
      vi.stubEnv('POSTONCE_THREADS_INSIGHTS', setting);
      const { url } = await new ThreadsProvider().generateAuthUrl();
      expect(new URL(url).searchParams.get('scope')!.split(',').includes('threads_manage_insights')).toBe(asked);
    }
  }, 120000);

  it('the Threads plug that reads likes and replies is not offered while its permissions are not asked for', async () => {
    const { ThreadsProvider } = await load('../../integrations/social/threads.provider');
    const plugs: { identifier: string; disabled?: boolean }[] = Reflect.getMetadata('custom:plug', ThreadsProvider.prototype);
    expect(plugs.filter((plug) => !plug.disabled)).toEqual([]);
  }, 120000);
});
