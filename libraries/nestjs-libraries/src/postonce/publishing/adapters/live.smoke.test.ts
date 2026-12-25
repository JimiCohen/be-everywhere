import { describe, expect, it } from 'vitest';
import { blueskyChecks } from './bluesky.checks';
import { mastodonChecks } from './mastodon.checks';
import { getJson, htmlToText, type Http } from './upstream.adapter';

/**
 * Phase 5 live smoke test, read side (AR-2.10, AR-2.13). Runs only with
 * POSTONCE_LIVE=1. It needs no credentials and posts nothing: it runs the real
 * lookup and verification code against a public account's latest post on the
 * real platform APIs, so a change in a platform's response shape shows up here.
 * The publish side needs a connected account: see docs/SMOKE-PHASE5.md.
 *
 *   POSTONCE_LIVE=1 npx vitest run --config libraries/nestjs-libraries/src/postonce/vitest.config.mts live.smoke
 */
const http: Http = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
const live = process.env.POSTONCE_LIVE === '1';
const account = (internalId: string) => ({ internalId, profile: null, token: 'not-used' });

describe.skipIf(!live)('live smoke: Bluesky read side', () => {
  it('finds the latest post of a public account by its text, then verifies its permalink', async () => {
    const handle = await getJson(http, 'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=bsky.app');
    const did = (handle.body as { did: string }).did;
    const feed = await getJson(http, `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${did}&limit=10&filter=posts_no_replies`);
    const latest = (feed.body as { feed: { post: { uri: string; author: { did: string }; record: { text: string; createdAt: string } } }[] }).feed.find(
      (f) => f.post.author.did === did
    )!.post;

    const checks = blueskyChecks(http);
    const ctx = { account: account(did), text: latest.record.text, since: new Date(latest.record.createdAt) };
    const found = await checks.lookup(ctx);
    expect(found).toMatchObject({ kind: 'found', externalId: latest.uri });

    const verified = await checks.verify(ctx, latest.uri);
    expect(verified.kind).toBe('live');
    if (verified.kind === 'live') expect(verified.permalink).toMatch(/^https:\/\/bsky\.app\/profile\/did:/);

    const absent = await checks.lookup({ ...ctx, text: `postonce smoke ${Date.now()}`, since: new Date() });
    expect(absent.kind).toBe('not_found');
  }, 60_000);
});

describe.skipIf(!live)('live smoke: Mastodon read side', () => {
  it('finds the latest status of a public account by its text without a token, then verifies it', async () => {
    const instance = 'https://mastodon.social';
    const lookup = await getJson(http, `${instance}/api/v1/accounts/lookup?acct=Mastodon`);
    const id = (lookup.body as { id: string }).id;
    const statuses = await getJson(http, `${instance}/api/v1/accounts/${id}/statuses?limit=1&exclude_reblogs=true`);
    const latest = (statuses.body as { id: string; content: string; created_at: string }[])[0];

    const checks = mastodonChecks(http, () => instance);
    const ctx = { account: account(id), text: htmlToText(latest.content), since: new Date(latest.created_at) };
    const found = await checks.lookup(ctx);
    expect(found).toMatchObject({ kind: 'found', externalId: latest.id });

    const verified = await checks.verify(ctx, latest.id);
    expect(verified.kind).toBe('live');
    if (verified.kind === 'live') expect(verified.permalink).toMatch(/^https:\/\/mastodon\.social\/@/);
  }, 60_000);
});
