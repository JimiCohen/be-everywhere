import type { LookupResult, VerifyResult } from '../adapter';
import { CLOCK_SKEW_MS, getJson, sameText, type CheckContext, type Http, type PlatformChecks } from './upstream.adapter';

/**
 * Bluesky (AT Protocol). Lookup reads the account's own repository on its PDS
 * (`com.atproto.repo.listRecords`, no login needed); verification reads the
 * post from the public AppView (`app.bsky.feed.getPosts`, no login needed).
 * Sources: bsky.network/docs/api-directory, endpoints.bsky.app, atproto.com/specs/did.
 */

const PUBLIC_APPVIEW = 'https://public.api.bsky.app';
const PLC_DIRECTORY = 'https://plc.directory';
const PAGE = 100;

interface PostRecord {
  uri: string;
  value?: { text?: string; createdAt?: string };
}

export const blueskyPermalink = (did: string, uri: string) => `https://bsky.app/profile/${did}/post/${uri.split('/').pop()}`;

/** The PDS host from the DID document: did:plc through plc.directory, did:web from the domain. */
export async function resolvePds(http: Http, did: string): Promise<string | null> {
  const url = did.startsWith('did:plc:')
    ? `${PLC_DIRECTORY}/${encodeURIComponent(did)}`
    : did.startsWith('did:web:')
      ? `https://${did.slice('did:web:'.length)}/.well-known/did.json`
      : null;
  if (!url) return null;
  const res = await getJson(http, url);
  if (res.status !== 200) return null;
  const services = (res.body as { service?: { id?: string; type?: string; serviceEndpoint?: string }[] })?.service ?? [];
  const pds = services.find((s) => (s.id === '#atproto_pds' || s.id?.endsWith('#atproto_pds')) && s.type === 'AtprotoPersonalDataServer');
  return pds?.serviceEndpoint?.replace(/\/$/, '') ?? null;
}

export function blueskyChecks(http: Http): PlatformChecks {
  return {
    platform: 'bluesky',
    displayName: 'Bluesky',

    async lookup({ account, text, since }: CheckContext): Promise<LookupResult> {
      const did = account.internalId;
      const pds = await resolvePds(http, did);
      if (!pds) return { kind: 'not_found', certain: false, raw: { code: 'pds_not_resolved' } };
      const res = await getJson(
        http,
        `${pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}&collection=app.bsky.feed.post&limit=${PAGE}`,
      );
      const raw = { httpStatus: res.status, body: res.body, retryAfterSec: res.retryAfterSec };
      if (res.status !== 200) return { kind: 'not_found', certain: false, raw };
      const body = res.body as { records?: PostRecord[]; cursor?: string };
      const records = body.records ?? [];
      const time = (r: PostRecord) => Date.parse(r.value?.createdAt ?? '');
      const after = since.getTime() - CLOCK_SKEW_MS;
      const match = records.find((r) => time(r) >= after && sameText(r.value?.text ?? '', text));
      if (match) return { kind: 'found', externalId: match.uri, permalink: blueskyPermalink(did, match.uri), raw };
      // Absence is certain only if this page holds every post made since `since`: the whole repository
      // (no cursor), or a newest-first page that reaches back past `since`. The docs do not state the order, so it is checked.
      const times = records.map(time);
      const newestFirst = times.every((t, i) => i === 0 || t <= times[i - 1]);
      const certain = !body.cursor || (newestFirst && times.length > 0 && times[times.length - 1] < after);
      return { kind: 'not_found', certain, raw };
    },

    async verify({ account }: CheckContext, uri: string): Promise<VerifyResult> {
      const res = await getJson(http, `${PUBLIC_APPVIEW}/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(uri)}`);
      const raw = { httpStatus: res.status, body: res.body };
      const posts = (res.body as { posts?: { uri: string }[] })?.posts ?? [];
      if (res.status === 200 && posts.some((p) => p.uri === uri)) {
        return { kind: 'live', permalink: blueskyPermalink(account.internalId, uri), raw };
      }
      return { kind: 'pending', raw };
    },
  };
}
