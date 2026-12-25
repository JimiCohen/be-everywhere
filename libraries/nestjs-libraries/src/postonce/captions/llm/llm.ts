/**
 * The single interface every PostOnce model call goes through (AR-8.2).
 * Callers pass plain text built from the post, the brief, the playbook and the voice profile.
 * Never an Integration row, a token or a key (AR-8.5): `assertNoSecrets` refuses a request that contains one.
 */

export type LlmStage = 'brief' | 'generate' | 'repair' | 'fidelity' | 'judge';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  stage: LlmStage;
  messages: LlmMessage[];
  /** what the call is for, e.g. the platform; used by recordings and logs */
  tag?: string;
  temperature?: number;
}

export interface LlmResponse {
  text: string;
  model: string;
  usage?: { promptTokens: number; completionTokens: number };
}

export interface LlmClient {
  /** model used for a stage; config, never hardcoded at the call site */
  modelFor(stage: LlmStage): string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export class LlmSecretError extends Error {
  constructor(stage: LlmStage, kind: string) {
    super(`Refused to send the ${stage} request: it contains what looks like a ${kind}. Remove it from the post and try again.`);
    this.name = 'LlmSecretError';
  }
}

/** Credential shapes (AR-8.5). Also used to scrub raw platform responses before they are stored (AR-2.7). */
export const SECRET_PATTERNS: [string, RegExp][] = [
  ['OpenRouter or OpenAI key', /\bsk-(?:or-v1-|proj-|ant-)?[A-Za-z0-9_-]{20,}/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i],
  ['JSON web token', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['Slack token', /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Meta access token', /\bEAA[A-Za-z0-9]{30,}/],
  ['Telegram bot token', /(?<!\d)\d{6,12}:AA[A-Za-z0-9_-]{30,}/],
  ['token parameter', /\b(?:access_token|refresh_token|client_secret|api_key)=[^\s&]+/i],
  ['signed link parameter', /[?&](?:token|key|secret|password|sig|signature|auth)=[^\s&]{8,}/i],
];

/** Throws LlmSecretError if any message looks like it carries a credential (AR-8.5). The error never repeats it. */
export function assertNoSecrets(req: LlmRequest, extra: string[] = []): void {
  for (const m of req.messages) {
    for (const [kind, re] of SECRET_PATTERNS) if (re.test(m.content)) throw new LlmSecretError(req.stage, kind);
    for (const s of extra) if (s && m.content.includes(s)) throw new LlmSecretError(req.stage, 'configured API key');
  }
}

/** The first JSON object in a model reply (bare or in a code fence), or undefined. */
export function parseJsonReply(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return undefined;
  }
}
