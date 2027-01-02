import { describe, expect, it, vi } from 'vitest';
import recorded from '../recordings/openrouter-chat-completion.json';
import { assertNoSecrets, LlmError, LlmSecretError, parseJsonReply } from './llm';
import { captionAiConfigured, captionAiProven, DEFAULT_MODEL, llmFromEnv, OpenRouterClient } from './openrouter.client';
import { RecordedLlm } from './recorded.llm';

const okFetch = (body: unknown = recorded, status = 200) =>
  vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));

const client = (fetchFn: ReturnType<typeof okFetch>, stageModels = {}) =>
  new OpenRouterClient({ apiKey: 'sk-or-v1-testkey0000000000000000', model: DEFAULT_MODEL, stageModels, fetch: fetchFn, sleep: async () => undefined });

describe('AR-8.2 one LLM interface, OpenRouter behind it, model from config', () => {
  it('AR-8.2 sends an OpenAI-compatible chat request to OpenRouter with the configured model', async () => {
    const f = okFetch();
    const res = await client(f).complete({ stage: 'generate', messages: [{ role: 'user', content: 'hi' }] });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe(DEFAULT_MODEL);
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(res.text).toBe(recorded.choices[0].message.content);
    expect(res.model).toBe(recorded.model);
    expect(res.usage).toEqual({ promptTokens: 812, completionTokens: 164 });
  });

  it('D-177 asks for providers that do not collect what they receive, whatever the stage', async () => {
    const f = okFetch();
    await client(f, { judge: 'anthropic/claude-haiku-5.5' }).complete({ stage: 'judge', messages: [{ role: 'user', content: 'x' }] });
    expect(JSON.parse(String(f.mock.calls[0][1].body)).provider).toEqual({ data_collection: 'deny' });
  });

  it('AR-8.2 default model is the slug listed on openrouter.ai/models', () => {
    expect(DEFAULT_MODEL).toBe('anthropic/claude-haiku-5.5');
  });

  it('AR-8.2 a stage can use its own model', async () => {
    const f = okFetch();
    await client(f, { fidelity: 'anthropic/claude-haiku-5.5' }).complete({ stage: 'fidelity', messages: [{ role: 'user', content: 'x' }] });
    expect(JSON.parse(String(f.mock.calls[0][1].body)).model).toBe('anthropic/claude-haiku-5.5');
  });

  it('AR-8.8 the key travels in a header, never in the URL', async () => {
    const f = okFetch();
    await client(f).complete({ stage: 'generate', messages: [{ role: 'user', content: 'x' }] });
    const [url, init] = f.mock.calls[0];
    expect(url).not.toContain('sk-or');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-or-v1-testkey0000000000000000');
  });

  it('AR-8.2 an HTTP error becomes an LlmError that marks 429 and 5xx retryable and never repeats the key', async () => {
    const f = okFetch({ error: { message: 'Rate limited' } }, 429);
    const err = await client(f).complete({ stage: 'generate', messages: [{ role: 'user', content: 'x' }] }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.status).toBe(429);
    expect(err.retryable).toBe(true);
    expect(err.message).toContain('Rate limited');
    expect(err.message).not.toContain('sk-or');
    const bad = await client(okFetch({ error: { message: 'Bad model' } }, 400)).complete({ stage: 'generate', messages: [{ role: 'user', content: 'x' }] }).catch((e) => e);
    expect(bad.retryable).toBe(false);
  });

  it('AR-8.2 a 429 or 5xx is retried before giving up; a 400 is not', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(recorded), { status: 200 }));
    const c = new OpenRouterClient({ apiKey: 'sk-or-v1-testkey0000000000000000', model: DEFAULT_MODEL, fetch: f, sleep: async () => undefined });
    expect((await c.complete({ stage: 'generate', messages: [{ role: 'user', content: 'x' }] })).model).toBe(recorded.model);
    expect(f).toHaveBeenCalledTimes(2);
    const bad = okFetch({ error: { message: 'Bad model' } }, 400);
    await new OpenRouterClient({ apiKey: 'sk-or-v1-testkey0000000000000000', model: DEFAULT_MODEL, fetch: bad, sleep: async () => undefined })
      .complete({ stage: 'generate', messages: [{ role: 'user', content: 'x' }] })
      .catch(() => undefined);
    expect(bad).toHaveBeenCalledTimes(1);
  });

  it('AR-8.2 an empty reply is an error, not an empty caption', async () => {
    const err = await client(okFetch({ model: 'm', choices: [] })).complete({ stage: 'generate', messages: [{ role: 'user', content: 'x' }] }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
  });

  it('AR-8.2 llmFromEnv reads the key and model from the environment it is given and fails loudly without a key', () => {
    expect(() => llmFromEnv({})).toThrow(/OPENROUTER_API_KEY/);
    const c = llmFromEnv({ OPENROUTER_API_KEY: 'sk-or-v1-abc0000000000000000000', POSTONCE_LLM_MODEL: 'anthropic/claude-sonnet-5.5', POSTONCE_LLM_MODEL_FIDELITY: 'anthropic/claude-haiku-5.5' });
    expect(c.modelFor('generate')).toBe('anthropic/claude-sonnet-5.5');
    expect(c.modelFor('fidelity')).toBe('anthropic/claude-haiku-5.5');
    expect(llmFromEnv({ OPENROUTER_API_KEY: 'sk-or-v1-abc0000000000000000000' }).modelFor('brief')).toBe(DEFAULT_MODEL);
  });

  it('AR-8.2 the pipeline accepts any LlmClient: the recorded fake replays by stage and tag', async () => {
    const llm = new RecordedLlm([
      { stage: 'generate', tag: 'x', reply: '{"a":1}' },
      { stage: 'generate', tag: 'threads', reply: '{"a":2}' },
    ]);
    expect((await llm.complete({ stage: 'generate', tag: 'threads', messages: [] })).text).toBe('{"a":2}');
    expect((await llm.complete({ stage: 'generate', tag: 'x', messages: [] })).text).toBe('{"a":1}');
    await expect(llm.complete({ stage: 'generate', tag: 'x', messages: [] })).rejects.toThrow(/No recording/);
    expect(llm.calls).toHaveLength(3);
  });
});

describe('AR-8.5 no token or secret ever reaches the model', () => {
  const secrets = [
    'sk-or-v1-5d3f1a2b3c4d5e6f7a8b9c0d1e2f3a4b',
    'sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345',
    'Bearer abcdefghijklmnopqrstuvwxyz0123456789',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'AKIAABCDEFGHIJKLMNOP',
    'access_token=abc123def456',
    'EAABwzLixnjYBAKZCZBZCZA0abcdefghijklmnopqrstuvwxyz',
    'https://cdn.example.com/file.mp4?token=9f8e7d6c5b4a3210',
    'https://api.example.com/x?key=abcdef0123456789',
  ];
  for (const s of secrets)
    it(`AR-8.5 refuses a request containing ${s.slice(0, 12)}...`, () => {
      expect(() => assertNoSecrets({ stage: 'generate', messages: [{ role: 'user', content: `Post: ${s}` }] })).toThrow(LlmSecretError);
    });

  it('AR-8.5 the error says where, without repeating the secret', () => {
    let err: Error | undefined;
    try {
      assertNoSecrets({ stage: 'brief', messages: [{ role: 'user', content: 'x sk-or-v1-5d3f1a2b3c4d5e6f7a8b9c0d1e2f3a4b' }] });
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeInstanceOf(LlmSecretError);
    expect(err?.message).not.toContain('5d3f1a2b');
  });

  it('AR-8.5 ordinary captions with links, handles and numbers pass', () => {
    expect(() =>
      assertNoSecrets({
        stage: 'generate',
        messages: [{ role: 'user', content: 'We planted 1,200 trees with @treegens. Read https://treegens.org/report?utm_source=x #climate' }],
      }),
    ).not.toThrow();
  });

  it('AR-8.5 the OpenRouter client checks before sending: fetch is never called', async () => {
    const f = okFetch();
    await expect(
      client(f).complete({ stage: 'generate', messages: [{ role: 'user', content: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' }] }),
    ).rejects.toThrow(LlmSecretError);
    expect(f).not.toHaveBeenCalled();
  });

  it('AR-8.5 the client refuses a request that contains its own API key', async () => {
    const f = okFetch();
    await expect(
      client(f).complete({ stage: 'generate', messages: [{ role: 'user', content: 'key sk-or-v1-testkey0000000000000000' }] }),
    ).rejects.toThrow(LlmSecretError);
  });
});

describe('model replies are parsed as JSON, never used as raw text', () => {
  it('parses a bare JSON object and one wrapped in a code fence', () => {
    expect(parseJsonReply('{"caption":"hi"}')).toEqual({ caption: 'hi' });
    expect(parseJsonReply('Here you go:\n```json\n{"caption":"hi"}\n```')).toEqual({ caption: 'hi' });
  });
  it('returns undefined for a reply with no JSON object', () => {
    expect(parseJsonReply('Sorry, I cannot help')).toBeUndefined();
  });
});

describe('D-190 the public promise that drafting works', () => {
  it('D-190 the key alone lets the app try a draft, but is no promise to the public', () => {
    expect(captionAiConfigured({ OPENROUTER_API_KEY: 'k' })).toBe(true);
    expect(captionAiProven({ OPENROUTER_API_KEY: 'k' })).toBe(false);
  });
  it('D-190 the promise needs the key and POSTONCE_AI_DRAFTING=true, nothing else', () => {
    expect(captionAiProven({})).toBe(false);
    expect(captionAiProven({ POSTONCE_AI_DRAFTING: 'true' })).toBe(false);
    expect(captionAiProven({ OPENROUTER_API_KEY: 'k', POSTONCE_AI_DRAFTING: '1' })).toBe(false);
    expect(captionAiProven({ OPENROUTER_API_KEY: 'k', POSTONCE_AI_DRAFTING: 'true' })).toBe(true);
  });
});
