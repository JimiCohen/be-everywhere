import { Injectable } from '@nestjs/common';
import type { LlmClient } from './llm';
import { captionAiConfigured, llmFromEnv } from './openrouter.client';

/**
 * The caption engine's model client for the running app, built from the environment.
 * Null when OPENROUTER_API_KEY is not set: callers say so plainly and make nothing up.
 * The key stays inside the client (AR-8.5); this service never returns or logs it.
 */
@Injectable()
export class CaptionLlm {
  available(): boolean {
    return captionAiConfigured(process.env);
  }

  client(): LlmClient | null {
    return this.available() ? llmFromEnv(process.env) : null;
  }
}
