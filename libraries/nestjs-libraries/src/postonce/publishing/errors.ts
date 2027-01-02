import { SECRET_PATTERNS } from '../captions/llm/llm';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Error classes (AR-2.9). Transient errors are retried with backoff and jitter;
 * permanent errors stop and explain. `mayHavePosted` says whether the platform
 * could have created the post despite the error (timeouts, 5xx, resets): such a
 * target is never re-sent blindly, the platform is asked first (AR-2.13).
 */

export interface RawResponse {
  httpStatus?: number;
  /** platform or network error code, e.g. "ECONNRESET", "invalid_token" */
  code?: string;
  body?: unknown;
  retryAfterSec?: number;
}

export interface PublishFailure {
  class: 'transient' | 'permanent';
  mayHavePosted: boolean;
  /** the account must be reconnected before this can succeed (AR-3.4, AR-3.8) */
  reconnect: boolean;
  /** plain words: what happened */
  reason: string;
  /** plain words: what to do */
  userHint: string;
  retryAfterSec?: number;
  raw: RawResponse;
}

/** Scheduler policy, not a platform limit: transient retries before a target counts as failed. */
export const MAX_TRANSIENT_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_RAW_CHARS = 8_000;
/** how much of a platform's own answer is shown to the person */
const MAX_ANSWER_CHARS = 200;

/** What to do with a post the platform rejected. There is no screen that opens a scheduled post for editing (D-163). */
const REJECTED_HINT = 'Retry sends the same text again. To change the text, skip this post and write it again in Schedule.';

const NEVER_SENT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const IN_FLIGHT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ECONNABORTED']);

function failure(
  raw: RawResponse,
  cls: PublishFailure['class'],
  mayHavePosted: boolean,
  reason: string,
  userHint: string,
  reconnect = false,
): PublishFailure {
  return { class: cls, mayHavePosted, reconnect, reason, userHint, raw, ...(raw.retryAfterSec ? { retryAfterSec: raw.retryAfterSec } : {}) };
}

export function classifyHttpFailure(raw: RawResponse, platformName: string): PublishFailure {
  const s = raw.httpStatus;
  const code = raw.code?.toUpperCase();

  if (!s && code && NEVER_SENT_CODES.has(code)) {
    return failure(raw, 'transient', false, `${BRAND.name} could not reach ${platformName}.`, `Nothing to do. ${BRAND.name} tries again shortly.`);
  }
  if (!s && code && IN_FLIGHT_CODES.has(code)) {
    return failure(
      raw,
      'transient',
      true,
      `The connection to ${platformName} dropped while the post was being sent.`,
      `${BRAND.name} checks whether ${platformName} got the post before it tries again.`,
    );
  }
  if (s === 429 || s === 425) {
    return failure(raw, 'transient', false, `${platformName} asked ${BRAND.name} to slow down.`, `Nothing to do. ${BRAND.name} tries again after the wait the platform asked for.`);
  }
  if (s === 408 || (s !== undefined && s >= 500)) {
    return failure(
      raw,
      'transient',
      true,
      `${platformName} had a problem on its side (error ${s}).`,
      `${BRAND.name} checks whether ${platformName} got the post before it tries again.`,
    );
  }
  if (s === 401) {
    return failure(
      raw,
      'permanent',
      false,
      `The connection to ${platformName} expired or was revoked.`,
      `Reconnect your ${platformName} account, then retry.`,
      true,
    );
  }
  if (s === 403) {
    return failure(
      raw,
      'permanent',
      false,
      `${platformName} refused this post: the account is missing a permission.`,
      `Check the account's permissions on ${platformName}, reconnect if needed, then retry.`,
    );
  }
  if (s !== undefined && s >= 400) {
    return failure(
      raw,
      'permanent',
      false,
      `${platformName} rejected the post (error ${s}).`,
      REJECTED_HINT,
    );
  }
  return failure(
    raw,
    'permanent',
    true,
    `${BRAND.name} could not tell what ${platformName} answered.`,
    `Check your ${platformName} profile first. If the post is there, mark it as posted; if not, retry.`,
  );
}

/** The upstream provider's plain-words message as a sentence of its own, or null when it gives none. */
function upstreamSentence(message: unknown): string | null {
  const text = typeof message === 'string' ? redact(message).trim() : '';
  if (!text || /^unknown( error)?$/i.test(text)) return null;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** What the platform itself answered, as an upstream bad_body failure carries it (`details[0].json`), parsed. Null when there is none. */
function platformAnswer(details: unknown): unknown {
  const json = Array.isArray(details) ? (details[0] as { json?: unknown } | undefined)?.json : undefined;
  if (typeof json !== 'string' || !json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** The words of a platform's answer, from the places platforms put them. Credentials removed, one line, cut where the person can see it. */
function answerWords(answer: unknown): string | null {
  if (!answer || typeof answer !== 'object') return null;
  const a = answer as Record<string, unknown>;
  const inner = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const first = inner(Array.isArray(a.errors) ? a.errors[0] : undefined);
  // `error` is often only a code; a sentence has spaces (Mastodon)
  const sentence = typeof a.error === 'string' && a.error.trim().includes(' ') ? a.error : undefined;
  const found = [a.message, a.detail, a.error_description, inner(a.error).message, first.message, first.detail, sentence].find(
    (v): v is string => typeof v === 'string' && !!v.trim(),
  );
  if (!found) return null;
  const line = redact(found).replace(/\s+/g, ' ').trim();
  return line.length > MAX_ANSWER_CHARS ? `${line.slice(0, MAX_ANSWER_CHARS)}...` : line;
}

/** What a platform said in an upstream failure, in its own words, also when it did not say it in JSON. Null for a page or for nothing. */
export function platformWords(err: unknown): string | null {
  const { details } = (err ?? {}) as { details?: { json?: unknown }[] };
  const answer = platformAnswer(details);
  if (answer && typeof answer === 'object') return answerWords(answer);
  const text = details?.[0]?.json;
  return typeof text === 'string' && !text.includes('<') ? answerWords({ message: text }) : null;
}

/** The HTTP status inside a platform's answer, when it is one that means "try later" (the platform was down, or asked for a pause). */
function answerStatus(answer: unknown): number | undefined {
  const status = answer && typeof answer === 'object' ? (answer as { status?: unknown }).status : undefined;
  return typeof status === 'number' && (status === 408 || status === 425 || status === 429 || (status >= 500 && status < 600)) ? status : undefined;
}

/** Maps an error thrown by an adapter, including upstream provider ApplicationFailure types. */
export function classifyThrown(err: unknown, platformName: string): PublishFailure {
  const e = (err ?? {}) as {
    type?: string;
    code?: string;
    status?: number;
    message?: string;
    response?: { status?: number };
    cause?: { code?: string };
    details?: unknown;
  };
  const raw: RawResponse = {
    // a bad_body failure of the publishing call carries the status it was answered with
    httpStatus: e.status ?? e.response?.status ?? (e.details as { status?: number }[] | undefined)?.[0]?.status,
    // Node's fetch reports network errors as "fetch failed" with the socket code on `cause`
    code: e.code ?? e.cause?.code ?? e.type,
    body: typeof e.message === 'string' ? e.message : undefined,
  };
  switch (e.type) {
    case 'refresh_token':
    case 'disconnect':
      return failure(
        raw,
        'permanent',
        false,
        `The connection to ${platformName} needs to be renewed.`,
        `Reconnect your ${platformName} account, then retry.`,
        true,
      );
    case 'bad_body': {
      // The message on a bad_body failure is the upstream provider's own plain words, not the platform's:
      // it is shown once, as it stands. What the platform answered rides in the failure's details.
      const answer = platformAnswer(e.details);
      // AR-2.7: the platform's answer is logged with the attempt, not only the upstream message
      const logged: RawResponse = answer === null ? raw : { ...raw, body: { message: raw.body, platform: answer } };
      // A platform that was down or asked for a pause did not reject the post: its status decides, and the post is tried again (AR-2.9).
      // The real status of a 5xx comes before what its body claims.
      const status = raw.httpStatus !== undefined && (raw.httpStatus >= 500 || raw.httpStatus === 429) ? raw.httpStatus : answerStatus(answer);
      if (status !== undefined) {
        // upstream code may have tried the call more than once before it gave up, so the platform is asked before the next try
        return {
          ...classifyHttpFailure({ ...logged, httpStatus: status }, platformName),
          mayHavePosted: true,
          userHint: `${BRAND.name} checks whether ${platformName} got the post before it tries again.`,
        };
      }
      const words = answerWords(answer);
      const said = upstreamSentence(e.message) ?? `${platformName} rejected the post.`;
      // the upstream message sometimes already holds the platform's words: they are not said twice
      const answered = words && !said.includes(words) ? ` ${platformName} answered: "${words}"` : '';
      return failure(logged, 'permanent', false, `${said}${answered}`, REJECTED_HINT);
    }
  }
  return classifyHttpFailure(raw, platformName);
}

/** Exponential backoff with equal jitter, never below the platform's Retry-After. */
export function backoffMs(attempt: number, random: () => number = Math.random, retryAfterSec?: number): number {
  const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1));
  const jittered = Math.round(ceiling / 2 + random() * (ceiling / 2));
  return Math.max(jittered, (retryAfterSec ?? 0) * 1000);
}

function redact(text: string): string {
  let out = text;
  for (const [, re] of SECRET_PATTERNS) out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), '[redacted]');
  return out;
}

/** The raw response as stored: credentials removed (AR-8.5), long bodies cut with a visible marker. */
export function scrubRaw(raw: RawResponse): RawResponse {
  if (raw.body === undefined) return { ...raw };
  let text = redact(typeof raw.body === 'string' ? raw.body : JSON.stringify(raw.body));
  if (text.length > MAX_RAW_CHARS) text = `${text.slice(0, MAX_RAW_CHARS)} [cut ${text.length - MAX_RAW_CHARS} characters]`;
  let body: unknown = text;
  if (typeof raw.body !== 'string') {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { ...raw, ...(raw.code ? { code: redact(raw.code) } : {}), body };
}

/** AR-5.3: the one wording for a post whose content no longer matches its approval. */
export const contentChanged = (name: string) => ({
  code: 'content_changed' as const,
  reason: `This ${name} post changed after you approved it, so ${BRAND.name} did not publish it.`,
  userHint: 'Skip this post, then write it again in Schedule and approve it there.',
});
