import { describe, expect, it } from 'vitest';
import { MAX_TRANSIENT_ATTEMPTS, backoffMs, classifyHttpFailure, classifyThrown, scrubRaw } from './errors';

// Recorded-shape error fixtures. Per-platform fixtures are added with each
// adapter in Phase 5; these cover the generic HTTP and network cases every
// adapter falls back to.
const FIXTURES = {
  rateLimited: { httpStatus: 429, code: 'Too Many Requests', body: { title: 'Too Many Requests', detail: 'Too Many Requests', type: 'about:blank', status: 429 } },
  serverError: { httpStatus: 503, code: 'Service Unavailable', body: { errors: [{ message: 'Over capacity', code: 130 }] } },
  gatewayTimeout: { httpStatus: 504, body: '<html>504 Gateway Time-out</html>' },
  unauthorized: { httpStatus: 401, code: 'invalid_token', body: { error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190 } } },
  forbidden: { httpStatus: 403, body: { detail: 'You are not permitted to perform this action.' } },
  badRequest: { httpStatus: 400, code: 'InvalidRequest', body: { error: 'InvalidRequest', message: 'Record/text must not be longer than 300 graphemes' } },
  tooLarge: { httpStatus: 413, body: { message: 'Payload too large' } },
  dnsFailure: { code: 'ENOTFOUND', body: 'getaddrinfo ENOTFOUND api.example.com' },
  refused: { code: 'ECONNREFUSED' },
  reset: { code: 'ECONNRESET' },
  timeout: { code: 'ETIMEDOUT' },
  connectTimeout: { code: 'UND_ERR_CONNECT_TIMEOUT' },
  answerTimeout: { code: 'UND_ERR_HEADERS_TIMEOUT' },
  answerCutOff: { code: 'UND_ERR_BODY_TIMEOUT' },
};

describe('AR-2.9 transient and permanent error classes', () => {
  it.each([
    ['rateLimited', 'transient', false],
    ['dnsFailure', 'transient', false],
    ['refused', 'transient', false],
    ['serverError', 'transient', true],
    ['gatewayTimeout', 'transient', true],
    ['reset', 'transient', true],
    ['timeout', 'transient', true],
    ['connectTimeout', 'transient', false],
    ['answerTimeout', 'transient', true],
    ['answerCutOff', 'transient', true],
    ['unauthorized', 'permanent', false],
    ['forbidden', 'permanent', false],
    ['badRequest', 'permanent', false],
    ['tooLarge', 'permanent', false],
  ] as const)('AR-2.9 %s is %s (may have posted: %s)', (name, cls, mayHavePosted) => {
    const f = classifyHttpFailure(FIXTURES[name], 'Bluesky');
    expect(f.class).toBe(cls);
    expect(f.mayHavePosted).toBe(mayHavePosted);
    expect(f.reason.length).toBeGreaterThan(10);
    expect(f.userHint.length).toBeGreaterThan(10);
    expect(f.reason).not.toMatch(/—/);
    expect(f.userHint).not.toMatch(/—/);
  });

  it('AR-2.9 a 401 asks to reconnect (AR-3.4)', () => {
    const f = classifyHttpFailure(FIXTURES.unauthorized, 'Instagram');
    expect(f.reconnect).toBe(true);
    expect(f.reason).toContain('Instagram');
  });

  it('AR-2.9 a response with no status and an unknown code is permanent and may have posted', () => {
    const f = classifyHttpFailure({ body: 'something odd' }, 'X');
    expect(f.class).toBe('permanent');
    expect(f.mayHavePosted).toBe(true);
  });

  it('AR-2.9 Retry-After is honoured as the minimum wait', () => {
    const f = classifyHttpFailure({ ...FIXTURES.rateLimited, retryAfterSec: 900 }, 'X');
    expect(f.retryAfterSec).toBe(900);
    expect(backoffMs(1, () => 0, f.retryAfterSec)).toBeGreaterThanOrEqual(900_000);
  });

  it('AR-2.9 backoff grows and is jittered within bounds', () => {
    const lo = [1, 2, 3, 4].map((n) => backoffMs(n, () => 0));
    const hi = [1, 2, 3, 4].map((n) => backoffMs(n, () => 0.999));
    for (let i = 0; i < 4; i++) expect(hi[i]).toBeGreaterThan(lo[i]);
    for (let i = 1; i < 4; i++) expect(lo[i]).toBeGreaterThan(lo[i - 1]);
    expect(backoffMs(30, () => 0.999)).toBeLessThanOrEqual(15 * 60_000);
    expect(MAX_TRANSIENT_ATTEMPTS).toBeGreaterThan(1);
  });

  it('AR-2.9 upstream provider errors thrown by adapters map to classes', () => {
    const fail = (type: string, details: unknown[] = []) => Object.assign(new Error('x'), { type, details });
    expect(classifyThrown(fail('refresh_token'), 'LinkedIn')).toMatchObject({ class: 'permanent', reconnect: true, mayHavePosted: false });
    expect(classifyThrown(fail('disconnect'), 'TikTok')).toMatchObject({ class: 'permanent', reconnect: true });
    expect(classifyThrown(fail('bad_body'), 'X')).toMatchObject({ class: 'permanent', reconnect: false, mayHavePosted: false });
    expect(classifyThrown(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), 'X')).toMatchObject({
      class: 'transient',
      mayHavePosted: true,
    });
    expect(classifyThrown(Object.assign(new Error('nope'), { response: { status: 429 } }), 'X')).toMatchObject({ class: 'transient', mayHavePosted: false });
  });

  it('AR-8.5 a Telegram bot token in a failed request URL is not stored', () => {
    const raw = scrubRaw({ body: 'EFATAL: request to https://api.telegram.org/bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw/sendMessage failed' });
    expect(String(raw.body)).not.toContain('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw');
  });

  it('AR-2.7 raw responses are stored without credentials (AR-8.5)', () => {
    const raw = scrubRaw({
      httpStatus: 400,
      body: { url: 'https://graph.example.com/me?access_token=EAABsbCS1iHgBAKZBZC9ZAZBZBdummyvaluevaluevalue123&fields=id', auth: 'Bearer abcdefghijklmnopqrstuvwxyz0123' },
    });
    const text = JSON.stringify(raw);
    expect(text).not.toContain('EAABsbCS1iHg');
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
    expect(text).toContain('[redacted]');
    expect(raw.httpStatus).toBe(400);
  });

  it('AR-2.7 a huge raw body is cut with a marker, never silently', () => {
    const raw = scrubRaw({ httpStatus: 500, body: 'x'.repeat(50_000) });
    expect(JSON.stringify(raw).length).toBeLessThan(20_000);
    expect(JSON.stringify(raw)).toContain('[cut');
  });
});

describe('AR-2.9 errors thrown by upstream providers and Node fetch', () => {
  it('AR-2.9 a dropped socket reported by fetch (code on cause) may have posted and is transient', () => {
    const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const f = classifyThrown(err, 'Mastodon');
    expect(f.class).toBe('transient');
    expect(f.mayHavePosted).toBe(true);
  });

  it('AR-2.9 DNS failure reported by fetch never reached the platform', () => {
    const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    const f = classifyThrown(err, 'Bluesky');
    expect(f.class).toBe('transient');
    expect(f.mayHavePosted).toBe(false);
  });

  it('AR-2.9 an upstream bad_body keeps its curated message in the reason', () => {
    const f = classifyThrown({ type: 'bad_body', message: 'Bluesky rejected the post, nothing was published' }, 'Bluesky');
    expect(f.class).toBe('permanent');
    expect(f.reason).toContain('Bluesky rejected the post, nothing was published');
  });
});

describe('D-163 what a refusal says to the person', () => {
  const curated = 'Bluesky rejected the post, nothing was published, please check the content and try again';
  const badBody = (json?: unknown, message = curated) => ({
    type: 'bad_body',
    message,
    ...(json === undefined ? {} : { details: [{ identifier: 'bluesky', json: typeof json === 'string' ? json : JSON.stringify(json), body: '{}' }] }),
  });

  it('AR-2.9 an upstream message is shown once, as its own sentence, not as what the platform "said"', () => {
    const f = classifyThrown(badBody(), 'Bluesky');
    expect(f.reason).toBe(`${curated}.`);
    expect(f.reason.match(/rejected the post/g)).toHaveLength(1);
    expect(f.reason).not.toMatch(/said:/);
  });

  it('AR-2.9 with no upstream message the reason still names the platform', () => {
    for (const message of ['', 'Unknown Error', 'UNKNOWN']) {
      expect(classifyThrown(badBody(undefined, message), 'Bluesky').reason).toBe('Bluesky rejected the post.');
    }
  });

  it("AR-2.9 the platform's own answer is added when the error carries one", () => {
    const f = classifyThrown(badBody({ error: 'InvalidRequest', message: 'Record text is too long' }), 'Bluesky');
    expect(f.reason).toBe(`${curated}. Bluesky answered: "Record text is too long"`);
  });

  it("AR-2.9 an answer nested the way other platforms send it is found, and one with no words is left out", () => {
    expect(classifyThrown(badBody({ error: { message: 'Duplicate content' } }), 'X').reason).toContain('X answered: "Duplicate content"');
    expect(classifyThrown(badBody({ errors: [{ detail: 'Text is too long.' }] }), 'X').reason).toContain('X answered: "Text is too long."');
    expect(classifyThrown(badBody('"InvalidRequest"'), 'Bluesky').reason).toBe(`${curated}.`);
    expect(classifyThrown(badBody({}), 'Bluesky').reason).toBe(`${curated}.`);
    expect(classifyThrown(badBody('not json'), 'Bluesky').reason).toBe(`${curated}.`);
  });

  it('AR-2.9 a platform that was down did not reject the post: the status in its answer decides, and the post is tried again', () => {
    const down = classifyThrown(
      badBody({ message: 'Service Unavailable', status: 503 }, 'Could not prepare the post for Bluesky, nothing was published: Service Unavailable'),
      'Bluesky',
    );
    expect(down).toMatchObject({ class: 'transient', reason: 'Bluesky had a problem on its side (error 503).' });
    expect(down.reason).not.toMatch(/rejected/);
    // AR-2.13: a 5xx is never re-sent blindly, the platform is asked first
    expect(down.mayHavePosted).toBe(true);
    expect(down.raw).toMatchObject({ httpStatus: 503, code: 'bad_body', body: { platform: { message: 'Service Unavailable', status: 503 } } });
    // upstream code may have retried the create call inside before it gave up, so a 429 here asks first too
    expect(classifyThrown(badBody({ title: 'Too Many Requests', status: 429 }), 'X')).toMatchObject({
      class: 'transient',
      mayHavePosted: true,
      userHint: 'Be Everywhere checks whether X got the post before it tries again.',
    });
  });

  it('AR-8.5 a credential inside the upstream message itself is never shown', () => {
    const f = classifyThrown(badBody(undefined, 'Could not prepare the post for Bluesky, nothing was published: bad header Bearer abcdefghijklmnopqrstuvwxyz012345'), 'Bluesky');
    expect(f.reason).not.toContain('abcdefghijklmnopqrstuvwxyz012345');
    expect(f.reason).toContain('[redacted]');
  });

  it('AR-2.9 a status that is not "try later" leaves a rejection a rejection', () => {
    for (const status of [400, 403, 422, 1, undefined]) {
      expect(classifyThrown(badBody({ message: 'Record text is too long', status }), 'Bluesky')).toMatchObject({ class: 'permanent', mayHavePosted: false });
    }
  });

  it("AR-2.9 the platform's answer is not repeated when the upstream message already holds it", () => {
    const said = 'Could not prepare the post for Bluesky, nothing was published: Blob is too large';
    expect(classifyThrown(badBody({ message: 'Blob is too large' }, said), 'Bluesky').reason).toBe(`${said}.`);
  });

  it("AR-8.5 a credential in the platform's answer is never shown, and a long answer is cut where the person can see it", () => {
    const leaked = classifyThrown(badBody({ message: 'Bad header Bearer abcdefghijklmnopqrstuvwxyz012345' }), 'Bluesky');
    expect(leaked.reason).not.toContain('abcdefghijklmnopqrstuvwxyz012345');
    expect(leaked.reason).toContain('[redacted]');
    const long = classifyThrown(badBody({ message: 'x'.repeat(900) }), 'Bluesky');
    expect(long.reason.length).toBeLessThan(curated.length + 320);
    expect(long.reason).toContain('...');
  });

  it("AR-2.7 the platform's answer is kept with the attempt, not only the upstream message", () => {
    const f = classifyThrown(badBody({ error: 'InvalidRequest', message: 'Record text is too long' }), 'Bluesky');
    expect(f.raw).toMatchObject({ code: 'bad_body', body: { message: curated, platform: { error: 'InvalidRequest', message: 'Record text is too long' } } });
    // nothing to add: the body stays the plain message, as before
    expect(classifyThrown(badBody(), 'Bluesky').raw.body).toBe(curated);
  });

  it('AR-2.8 every hint names only what the Failure centre offers: retry, move, skip, mark as posted, reconnect', () => {
    const hints = [
      ...[400, 401, 403, 404, 408, 422, 429, 500, 503, undefined].map((httpStatus) => classifyHttpFailure({ httpStatus }, 'Bluesky').userHint),
      ...['ENOTFOUND', 'ECONNRESET'].map((code) => classifyHttpFailure({ code }, 'Bluesky').userHint),
      ...['bad_body', 'refresh_token', 'disconnect'].map((type) => classifyThrown({ type, message: curated }, 'Bluesky').userHint),
    ];
    for (const hint of hints) {
      // there is no screen that opens a scheduled post for editing
      expect(hint).not.toMatch(/open the post|fix what/i);
      expect(hint).toMatch(/\.$/);
    }
    expect(classifyThrown(badBody(), 'Bluesky').userHint).toBe('Retry sends the same text again. To change the text, skip this post and write it again in Schedule.');
  });

  it('AR-2.8 every reason is a whole sentence, so the hint that follows it in an alert reads as a new one', () => {
    const reasons = [
      ...[400, 401, 403, 404, 408, 422, 429, 500, 503, undefined].map((httpStatus) => classifyHttpFailure({ httpStatus }, 'Bluesky').reason),
      classifyThrown(badBody(), 'Bluesky').reason,
      classifyThrown(badBody(undefined, 'TikTok refused the post'), 'TikTok').reason,
      classifyThrown(badBody({ message: 'Record text is too long' }), 'Bluesky').reason,
    ];
    for (const reason of reasons) expect(reason).toMatch(/[.!?"]$/);
  });
});
