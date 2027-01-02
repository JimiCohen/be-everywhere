import { assertNoSecrets, LlmClient, LlmError, LlmRequest, LlmResponse, LlmStage } from './llm';

/** The small model first, by the owner's rule on costs (D-224). Listed on https://openrouter.ai/api/v1/models, checked 2027-01-02. */
export const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5';
const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const STAGES: LlmStage[] = ['brief', 'generate', 'repair', 'fidelity', 'judge'];

export interface OpenRouterConfig {
  apiKey: string;
  model: string;
  /** cheaper models per stage, once the golden set shows they score the same (D-015) */
  stageModels?: Partial<Record<LlmStage, string>>;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** retries after a 429 or 5xx, with growing delay; default 2 */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

type ChatCompletion = {
  model?: string;
  choices?: { message?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
};

/** OpenRouter's OpenAI-compatible chat endpoint (D-015). The key goes in a header only (AR-8.8). */
export class OpenRouterClient implements LlmClient {
  constructor(private readonly config: OpenRouterConfig) {}

  modelFor(stage: LlmStage): string {
    return this.config.stageModels?.[stage] ?? this.config.model;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    assertNoSecrets(req, [this.config.apiKey]);
    const retries = this.config.maxRetries ?? 2;
    const sleep = this.config.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send(req);
      } catch (e) {
        if (!(e instanceof LlmError) || !e.retryable || attempt >= retries) throw e;
        await sleep(1000 * 2 ** attempt + Math.floor(Math.random() * 250));
      }
    }
  }

  private async send(req: LlmRequest): Promise<LlmResponse> {
    const doFetch = this.config.fetch ?? fetch;
    const res = await doFetch(`${this.config.baseUrl ?? DEFAULT_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        'Content-Type': 'application/json',
        'X-Title': 'PostOnce',
      },
      body: JSON.stringify({
        model: this.modelFor(req.stage),
        messages: req.messages,
        temperature: req.temperature ?? 0.4,
        // only providers that do not collect what they receive (D-177):
        // https://openrouter.ai/docs/guides/routing/provider-selection, read 2026-12-25
        provider: { data_collection: 'deny' },
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 120_000),
    });
    const body = (await res.json().catch(() => ({}))) as ChatCompletion;
    if (!res.ok) {
      const reason = body.error?.message ?? res.statusText ?? 'unknown error';
      throw new LlmError(`OpenRouter ${req.stage} call failed (${res.status}): ${reason}`, res.status, res.status === 429 || res.status >= 500);
    }
    const text = body.choices?.[0]?.message?.content;
    if (!text) throw new LlmError(`OpenRouter ${req.stage} call returned no text`, res.status, true);
    return {
      text,
      model: body.model ?? this.modelFor(req.stage),
      usage: body.usage
        ? { promptTokens: body.usage.prompt_tokens ?? 0, completionTokens: body.usage.completion_tokens ?? 0 }
        : undefined,
    };
  }
}

/** Whether the caption engine can try to run: the app asks here. A key says nothing about the account behind it. */
export const captionAiConfigured = (env: Record<string, string | undefined>): boolean => !!env.OPENROUTER_API_KEY;

/**
 * Whether a public page may say that drafting works (D-190). The key is not enough: the
 * account may hold no credit or refuse. POSTONCE_AI_DRAFTING=true is set by hand, only
 * after a real draft has succeeded on the live site.
 */
export const captionAiProven = (env: Record<string, string | undefined>): boolean =>
  captionAiConfigured(env) && env.POSTONCE_AI_DRAFTING === 'true';

/**
 * Builds the client from the environment it is handed (the running app passes process.env).
 * POSTONCE_LLM_MODEL sets the model; POSTONCE_LLM_MODEL_<STAGE> overrides one stage.
 */
export function llmFromEnv(env: Record<string, string | undefined>): OpenRouterClient {
  const apiKey = env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set: the caption engine cannot run without it.');
  const stageModels: Partial<Record<LlmStage, string>> = {};
  for (const s of STAGES) {
    const m = env[`POSTONCE_LLM_MODEL_${s.toUpperCase()}`];
    if (m) stageModels[s] = m;
  }
  return new OpenRouterClient({ apiKey, model: env.POSTONCE_LLM_MODEL || DEFAULT_MODEL, stageModels, baseUrl: env.OPENROUTER_BASE_URL });
}
