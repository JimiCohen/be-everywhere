import { ApiResponseError, TwitterApi } from 'twitter-api-v2';
import type { AccountRef } from './upstream.adapter';
import type { XReader } from './x.checks';

/**
 * Signed X reads with the account's own token, stored the way upstream's X
 * provider stores it: "oauth2:<bearer>" for OAuth 2, else "<token>:<secret>"
 * for OAuth 1.0a with the app's X_API_KEY and X_API_SECRET. The token is used
 * for the request only; errors keep X's status and problem body, never the token.
 */

const OAUTH2_PREFIX = 'oauth2:';

function client(token: string) {
  if (token.startsWith(OAUTH2_PREFIX)) return new TwitterApi(token.slice(OAUTH2_PREFIX.length));
  const [accessToken, accessSecret] = token.split(':');
  return new TwitterApi({ appKey: process.env.X_API_KEY!, appSecret: process.env.X_API_SECRET!, accessToken, accessSecret });
}

/** X wants RFC 3339 without milliseconds */
const rfc3339 = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

async function read(token: string, path: string, query: Record<string, string | number>) {
  try {
    const res = await client(token).v2.get(path, query, { fullResponse: true });
    return { status: 200, body: res.data };
  } catch (e) {
    if (e instanceof ApiResponseError) return { status: e.code, body: e.data };
    const err = e as { code?: string; message?: string };
    return { status: 0, body: { code: err.code ?? 'network_error', message: err.message ?? String(e) } };
  }
}

export class TwitterApiXReader implements XReader {
  timeline(account: AccountRef, startTime: Date, max: number) {
    return read(account.token, `users/${encodeURIComponent(account.internalId)}/tweets`, {
      start_time: rfc3339(startTime),
      max_results: Math.min(100, Math.max(5, max)),
      exclude: 'replies,retweets',
      // where each t.co address in the text leads
      'tweet.fields': 'entities',
    });
  }

  tweet(account: AccountRef, id: string) {
    return read(account.token, `tweets/${encodeURIComponent(id)}`, {});
  }
}
