import { HttpException, Injectable, Logger } from '@nestjs/common';
import { getProfile } from '../profiles';
import { BriefSource, getBrief } from '../captions/brief';
import { CaptionBriefRepository } from '../captions/brief-cache.repository';
import { generatePost, GeneratedVariant, GenerateVariantInput } from '../captions/generate';
import { CaptionLlm } from '../captions/llm/caption-llm.service';
import { LlmSecretError, type LlmClient } from '../captions/llm/llm';
import { loadPlaybook } from '../captions/playbook';
import { HandleMapService } from '../handles/handle-map.service';
import { PostOnceAdapters } from '../publishing/scheduler.service';
import type { Intent, Issue } from '../validators/types';
import { VoiceProfileService } from '../voice/voice-profile.service';
import { ComposeRepository } from './compose.repository';
import { limitsFor, UPLOADS_OFF } from '../account/workspace-limits';
import { filesOff, pickMedia, type MediaPreview } from './media.pick';
import { ScheduleRepository } from './schedule.repository';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export interface ComposeInput {
  masterCaption: string;
  link?: string;
  intent?: Intent;
  /** media library IDs, in order */
  mediaIds?: string[];
  /** every channel of the post: `regenerate` ones are written now, the others (locked or kept) count as already written (ALL-1) */
  channels: { integrationId: string; regenerate: boolean; caption?: string }[];
}

export interface ComposedVariant {
  integrationId: string;
  platform: string;
  channelName: string;
  format: string;
  status: GeneratedVariant['status'];
  caption: string;
  fields: Record<string, string>;
  issues: Issue[];
  changes: GeneratedVariant['changes'];
  explanation: string[];
  fidelity: GeneratedVariant['fidelity'] | null;
  attempts: number;
  model: string;
  /** the platform renditions shown in the preview */
  media: MediaPreview[];
}

const NO_AI = `Adapted captions need the AI key, which is not set up yet. You can still write each channel's text yourself.`;

/**
 * Phase 2b compose flow: the owner writes one master caption (plus media) and every selected channel
 * gets its own version from the caption engine (brief, generate, validate, repair, fidelity).
 * Nothing here posts: approving and scheduling go through ScheduleService (AR-5.3).
 */
@Injectable()
export class ComposeService {
  private readonly logger = new Logger(ComposeService.name);
  /** one adapt at a time per workspace: each one is several paid model calls */
  private readonly busy = new Set<string>();

  constructor(
    private _schedule: ScheduleRepository,
    private _adapters: PostOnceAdapters,
    private _voice: VoiceProfileService,
    private _handles: HandleMapService,
    private _briefs: CaptionBriefRepository,
    private _repository: ComposeRepository,
    private _llm: CaptionLlm,
  ) {}

  status(organizationId: string) {
    const ai = this._llm.available();
    return { ai, message: ai ? '' : NO_AI, filesOff: filesOff(process.env) ?? (limitsFor(organizationId, process.env)?.uploads === false ? UPLOADS_OFF : null) };
  }

  async adapt(organizationId: string, input: ComposeInput): Promise<{ variants: ComposedVariant[] }> {
    const llm = this._llm.client();
    if (!llm) throw new HttpException(NO_AI, 409);
    if (new Set(input.channels.map((c) => c.integrationId)).size !== input.channels.length)
      throw new HttpException('A channel is in this post twice.', 400);
    if (this.busy.has(organizationId)) throw new HttpException('Versions are already being written for this workspace. Wait for them to finish.', 409);
    this.busy.add(organizationId);
    try {
      return await this.write(organizationId, input, llm);
    } finally {
      this.busy.delete(organizationId);
    }
  }

  private async write(organizationId: string, input: ComposeInput, llm: LlmClient): Promise<{ variants: ComposedVariant[] }> {
    const channels = await this._schedule.channels(organizationId, input.channels.map((c) => c.integrationId));
    const byId = new Map(channels.map((c) => [c.id, c]));
    if (input.channels.some((c) => !byId.has(c.integrationId))) throw new HttpException('One of the channels is not one of your channels.', 404);

    const media = input.mediaIds?.length ? await this._repository.media(organizationId, input.mediaIds) : [];
    if (media.length !== (input.mediaIds?.length ?? 0)) throw new HttpException('One of the media files is not in your library.', 404);
    const ordered = (input.mediaIds ?? []).map((id) => media.find((m) => m.id === id)!);

    const voice = await this._voice.get(organizationId);
    const source: BriefSource = { masterCaption: input.masterCaption, link: input.link || undefined, brandFacts: await this._repository.brandFacts(organizationId) };
    const kept = input.channels
      .filter((c) => !c.regenerate)
      .map((c) => ({ platform: byId.get(c.integrationId)!.platform, caption: c.caption ?? '' }));

    let brief;
    try {
      ({ brief } = await getBrief(source, llm, this._briefs.forOrganization(organizationId)));
    } catch (e) {
      throw this.failure(e);
    }

    const out: ComposedVariant[] = [];
    const handlesFor = await this._handles.forOrganization(organizationId);
    const runnable: { integrationId: string; input: Omit<GenerateVariantInput, 'siblings'>; media: ComposedVariant['media'] }[] = [];
    for (const c of input.channels.filter((x) => x.regenerate)) {
      const channel = byId.get(c.integrationId)!;
      const profile = getProfile(channel.platform);
      if (!profile) {
        out.push(this.notWritten({ integrationId: channel.id, platform: channel.platform, channelName: channel.name }, 'text', `${BRAND.name} cannot publish to ${channel.name} yet.`));
        continue;
      }
      const base = { integrationId: channel.id, platform: channel.platform, channelName: channel.name };
      if (!this._adapters.get(channel.platform)) {
        out.push(this.notWritten(base, 'text', `${BRAND.name} cannot publish to ${channel.name} yet.`));
        continue;
      }
      let playbook: string;
      try {
        playbook = loadPlaybook(channel.platform);
      } catch {
        out.push(this.notWritten(base, 'text', `${BRAND.name} has no playbook for ${profile.displayName} yet, so it cannot adapt the caption. Write this version yourself.`));
        continue;
      }
      const off = filesOff(process.env);
      if (off && (ordered.length || !profile.formats.text)) {
        out.push(this.notWritten(base, 'text', off));
        continue;
      }
      const picked = pickMedia(ordered, channel.platform, profile, this._adapters.get(channel.platform)?.mediaFormats);
      if ('problem' in picked) {
        out.push(this.notWritten(base, picked.format, picked.problem));
        continue;
      }
      const handles = handlesFor(channel.platform);
      const accountTypes = this._adapters.get(channel.platform)?.accountTypes;
      runnable.push({
        integrationId: channel.id,
        media: picked.preview,
        input: {
          platform: channel.platform,
          format: picked.format,
          source,
          brief,
          voice,
          playbook,
          intent: input.intent ?? 'value_first',
          media: picked.info,
          options: { captionOnly: true, ...(accountTypes ? { accountTypes } : {}) },
          ownerFields: {},
          handles: handles.handles,
          knownHandles: handles.knownHandles,
          recentHashes: new Set(),
        },
      });
    }

    let generated: GeneratedVariant[] = [];
    try {
      generated = await generatePost(
        runnable.map((r) => r.input),
        llm,
        kept,
      );
    } catch (e) {
      throw this.failure(e);
    }
    generated.forEach((g, n) => {
      const r = runnable[n];
      const channel = byId.get(r.integrationId)!;
      out.push({
        integrationId: r.integrationId,
        platform: g.platform,
        channelName: channel.name,
        format: g.format,
        status: g.status,
        caption: g.variant.caption,
        fields: g.variant.fields,
        issues: g.issues,
        changes: g.changes,
        explanation: g.explanation,
        fidelity: g.fidelity ?? null,
        attempts: g.attempts,
        model: g.model,
        media: r.media,
      });
    });
    const order = input.channels.map((c) => c.integrationId);
    return { variants: out.sort((a, b) => order.indexOf(a.integrationId) - order.indexOf(b.integrationId)) };
  }

  private notWritten(base: Pick<ComposedVariant, 'integrationId' | 'platform' | 'channelName'>, format: string, message: string): ComposedVariant {
    return {
      ...base,
      format,
      status: 'needs_attention',
      caption: '',
      fields: {},
      issues: [{ ruleId: 'ENGINE-ADAPT', severity: 'block', message }],
      changes: [],
      explanation: [],
      fidelity: null,
      attempts: 0,
      model: '',
      media: [],
    };
  }

  private failure(e: unknown) {
    if (e instanceof HttpException) return e;
    if (e instanceof LlmSecretError) return new HttpException(e.message, 422);
    // the provider's own error text stays in the server log
    this.logger.warn(`Adapting failed: ${e instanceof Error ? e.message : String(e)}`);
    return new HttpException('The AI could not write the versions just now. Try again in a minute.', 502);
  }
}
