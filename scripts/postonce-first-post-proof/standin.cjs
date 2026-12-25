// A stand-in for Bluesky, for a LOCAL first-post proof run (D-163). It plays
// two servers by the name it is asked for: the account's own server (PDS,
// `standin.test`) and the public read side (`public.api.bsky.app`), which the
// app asks to confirm that a post is live. One made-up account lives here. It
// holds no real account, and edge.cjs keeps the app from reaching a real one.
//
// The request shapes follow the published lexicons (github.com/bluesky-social/atproto,
// lexicons/com/atproto/server/createSession.json, repo/createRecord.json,
// repo/listRecords.json and app/bsky/feed/getPosts.json): only the fields the app reads.
const https = require('node:https');
const fs = require('node:fs');
const crypto = require('node:crypto');

const need = (name) => {
  if (!process.env[name]) throw new Error(`standin.cjs needs ${name}`);
  return process.env[name];
};
const PORT = Number(need('STANDIN_PORT'));
const PDS_HOST = need('STANDIN_PDS_HOST');
const LOG = need('STANDIN_LOG');
// one word, read on every request, so a run can flip it: accept | refuse-post | refuse-login | busy
const MODE_FILE = need('STANDIN_MODE_FILE');
const ACCOUNT = JSON.parse(fs.readFileSync(need('STANDIN_ACCOUNT_FILE'), 'utf8'));

const DID = `did:web:${PDS_HOST}`;
const secret = crypto.randomBytes(32);
const records = [];
const tokens = new Set();

const mode = () => {
  try {
    return fs.readFileSync(MODE_FILE, 'utf8').trim() || 'accept';
  } catch {
    return 'accept';
  }
};
const note = (line) => fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (scope) => {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ typ: 'JWT', alg: 'HS256' })}.${b64({ scope, sub: DID, aud: DID, iat: now, exp: now + 7200, jti: crypto.randomUUID() })}`;
  const token = `${body}.${crypto.createHmac('sha256', secret).update(body).digest('base64url')}`;
  tokens.add(token);
  return token;
};
const session = () => ({
  accessJwt: jwt('com.atproto.appPass'),
  refreshJwt: jwt('com.atproto.refresh'),
  handle: ACCOUNT.handle,
  did: DID,
  active: true,
});
const profile = () => ({
  did: DID,
  handle: ACCOUNT.handle,
  displayName: ACCOUNT.displayName,
  followersCount: 0,
  followsCount: 0,
  postsCount: records.length,
});
// a record key in the shape Bluesky uses: 13 characters that sort by time
const recordKey = () => {
  const alphabet = '234567abcdefghijklmnopqrstuvwxyz';
  let n = BigInt(Date.now()) * 1000n * 1024n + BigInt(crypto.randomInt(1024));
  let key = '';
  for (let i = 0; i < 13; i++) {
    key = alphabet[Number(n % 32n)] + key;
    n /= 32n;
  }
  return key;
};
const contentId = (value) =>
  `bafyrei${crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').replace(/[018 9]/g, 'a').slice(0, 52)}`;

const answer = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
  return status;
};
const refuse = (res, status, error, message, headers) => answer(res, status, { error, message }, headers);
const signedIn = (req) => tokens.has((req.headers.authorization || '').replace(/^Bearer /, ''));

const pds = {
  'GET /xrpc/_health': (req, res) => answer(res, 200, { version: 'stand-in' }),
  'GET /.well-known/did.json': (req, res) =>
    answer(res, 200, {
      '@context': ['https://www.w3.org/ns/did/v1'],
      id: DID,
      alsoKnownAs: [`at://${ACCOUNT.handle}`],
      service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: `https://${PDS_HOST}` }],
    }),
  'GET /xrpc/com.atproto.server.describeServer': (req, res) =>
    answer(res, 200, { did: DID, availableUserDomains: [`.${PDS_HOST}`], inviteCodeRequired: false }),
  'POST /xrpc/com.atproto.server.createSession': (req, res, url, body) => {
    if (mode() === 'busy') return refuse(res, 503, 'UpstreamFailure', 'The stand-in is set to be unavailable.');
    const known = [ACCOUNT.handle, DID].includes(String(body.identifier || '').toLowerCase());
    if (mode() === 'refuse-login' || !known || body.password !== ACCOUNT.appPassword) {
      return refuse(res, 401, 'AuthenticationRequired', 'Invalid identifier or password');
    }
    return answer(res, 200, session());
  },
  'POST /xrpc/com.atproto.server.refreshSession': (req, res) =>
    signedIn(req) ? answer(res, 200, session()) : refuse(res, 400, 'ExpiredToken', 'Token has been revoked'),
  'GET /xrpc/com.atproto.server.getSession': (req, res) =>
    signedIn(req) ? answer(res, 200, { handle: ACCOUNT.handle, did: DID, active: true }) : refuse(res, 401, 'AuthenticationRequired', 'Sign in first'),
  'GET /xrpc/app.bsky.actor.getProfile': (req, res, url) =>
    [DID, ACCOUNT.handle].includes(url.searchParams.get('actor'))
      ? answer(res, 200, profile())
      : refuse(res, 400, 'InvalidRequest', 'Profile not found'),
  'GET /xrpc/com.atproto.identity.resolveHandle': (req, res, url) =>
    url.searchParams.get('handle') === ACCOUNT.handle
      ? answer(res, 200, { did: DID })
      : refuse(res, 400, 'InvalidRequest', 'Unable to resolve handle'),
  'POST /xrpc/com.atproto.repo.createRecord': (req, res, url, body) => {
    if (!signedIn(req)) return refuse(res, 401, 'AuthenticationRequired', 'Sign in first');
    if (mode() === 'busy') return refuse(res, 503, 'UpstreamFailure', 'The stand-in is set to be unavailable.');
    if (mode() === 'refuse-post') {
      return refuse(res, 400, 'InvalidRequest', 'The stand-in is set to refuse this post.');
    }
    if (body.repo !== DID || body.collection !== 'app.bsky.feed.post' || typeof body.record?.text !== 'string') {
      return refuse(res, 400, 'InvalidRequest', 'Only a text post to the stand-in account is understood.');
    }
    const uri = `at://${DID}/${body.collection}/${recordKey()}`;
    const record = { uri, cid: contentId(body.record), value: body.record };
    records.unshift(record);
    note(`POSTED ${uri} ${JSON.stringify(body.record.text)}`);
    return answer(res, 200, { uri, cid: record.cid, validationStatus: 'valid' });
  },
  'GET /xrpc/com.atproto.repo.listRecords': (req, res, url) =>
    url.searchParams.get('repo') === DID
      ? answer(res, 200, { records: records.slice(0, Number(url.searchParams.get('limit')) || 50) })
      : refuse(res, 400, 'InvalidRequest', 'Could not find repo'),
};

const publicReadSide = {
  'GET /xrpc/app.bsky.feed.getPosts': (req, res, url) => {
    const asked = url.searchParams.getAll('uris');
    return answer(res, 200, {
      posts: records
        .filter((record) => asked.includes(record.uri))
        .map((record) => ({
          uri: record.uri,
          cid: record.cid,
          author: { did: DID, handle: ACCOUNT.handle, displayName: ACCOUNT.displayName },
          record: record.value,
          indexedAt: record.value.createdAt || new Date().toISOString(),
        })),
    });
  },
};

const server = https.createServer(
  { key: fs.readFileSync(need('STANDIN_TLS_KEY')), cert: fs.readFileSync(need('STANDIN_TLS_CERT')) },
  (req, res) => {
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    const url = new URL(req.url, `https://${host}`);
    const routes = host === PDS_HOST ? pds : publicReadSide;
    const route = routes[`${req.method} ${url.pathname}`];
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      // the path only: a query or a body can carry what should not be written down
      const status = route
        ? route(req, res, url, body)
        : refuse(res, 501, 'MethodNotImplemented', `The stand-in does not answer ${req.method} ${url.pathname}`);
      note(`${route ? '' : 'NOT ANSWERED '}${host} ${req.method} ${url.pathname} -> ${status} [${mode()}]`);
    });
  }
);

server.listen(PORT, '127.0.0.1', () => note(`stand-in listening on 127.0.0.1:${PORT} as ${PDS_HOST} and the public read side`));
