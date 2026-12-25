import { assertNoSecrets, LlmClient, LlmRequest, LlmResponse } from './llm';

export interface Recording {
  stage: LlmRequest['stage'];
  /** matches LlmRequest.tag when set */
  tag?: string;
  reply: string;
}

/**
 * Test double for LlmClient: replays recorded replies in order, matched by stage and tag.
 * Runs the same secret check as the real client. A call with no recording left fails the test.
 */
export class RecordedLlm implements LlmClient {
  readonly calls: LlmRequest[] = [];
  private readonly left: Recording[];

  constructor(recordings: Recording[], private readonly model = 'recorded/fake') {
    this.left = [...recordings];
  }

  modelFor(): string {
    return this.model;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    assertNoSecrets(req);
    this.calls.push(req);
    const i = this.left.findIndex((r) => r.stage === req.stage && (r.tag === undefined || r.tag === req.tag));
    if (i < 0) throw new Error(`No recording left for stage ${req.stage}${req.tag ? ` tag ${req.tag}` : ''}`);
    const [rec] = this.left.splice(i, 1);
    return { text: rec.reply, model: this.model };
  }

  get unused(): Recording[] {
    return [...this.left];
  }
}
