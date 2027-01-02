import { HttpException, Injectable, Logger } from '@nestjs/common';
import { seenByNote } from '../connections/channel-notes';
import { getProfile } from '../profiles';
import { PostOnceAdapters } from '../publishing/scheduler.service';
import type { OwnPost } from '../publishing/adapter';
import { classifyThrown } from '../publishing/errors';
import { CLAIMABLE_STATES } from '../publishing/states';
import { VoiceProfileService } from '../voice/voice-profile.service';
import { HandleMapService } from '../handles/handle-map.service';
import { ComposeRepository } from './compose.repository';
import { filesOff, pickMedia, type MediaRow } from './media.pick';
import { planSchedule, type PlanContext, type ScheduleChannel, type ScheduleInput, type SchedulePlan } from './schedule.plan';
import { ScheduleRepository } from './schedule.repository';
import { WorkspaceLimitsService } from '../account/workspace-limits.service';

/** Asking costs calls of the platform's hourly limit. */
const OWN_POSTS_MS = 30_000;

export type ScheduleResult = { plan: SchedulePlan; created: { composedPostId: string; targets: { id: string; integrationId: string }[] } | null };

/** Schedule flow (Phase 5, 6 and 2b): check, then schedule the posts the owner approved, on the platforms with a live publisher (AR-5.3, X-7). */
@Injectable()
export class ScheduleService {
  private readonly logger = new Logger(ScheduleService.name);
  /** By channel, whose ID belongs to one workspace. */
  private _ownPosts = new Map<string, { until: number; posts: Promise<OwnPost[]> }>();

  constructor(
    private _repository: ScheduleRepository,
    private _adapters: PostOnceAdapters,
    private _voice: VoiceProfileService,
    private _handles: HandleMapService,
    private _media: ComposeRepository,
    private _limits: WorkspaceLimitsService,
  ) {}

  async check(organizationId: string, input: ScheduleInput, requireApproval = false): Promise<SchedulePlan> {
    const channels = await this._repository.channels(organizationId, input.variants.map((v) => v.integrationId));
    const rows = input.mediaIds?.length ? await this._media.media(organizationId, input.mediaIds) : [];
    const media = (input.mediaIds ?? []).flatMap((id) => rows.filter((m) => m.id === id));
    return planSchedule(input, channels, {
      now: new Date(),
      canPublish: (platform) => !!this._adapters.get(platform),
      mediaFormats: (platform) => this._adapters.get(platform)?.mediaFormats,
      accountTypes: (platform) => this._adapters.get(platform)?.accountTypes,
      filesOff: filesOff(process.env),
      media,
      posting: await this.choices(organizationId, input, channels, media),
      voice: (await this._voice.get(organizationId)).rules,
      knownHandles: ((map) => (platform: string) => map(platform).knownHandles)(await this._handles.forOrganization(organizationId)),
      requireApproval,
    });
  }

  /** For each channel whose platform has a posting screen: the choices, checked with the platform as they stand now (D-183). */
  private async choices(organizationId: string, input: ScheduleInput, channels: ScheduleChannel[], media: MediaRow[]) {
    const out: NonNullable<PlanContext['posting']> = new Map();
    for (const { id, platform } of channels) {
      const posting = this._adapters.get(platform)?.posting;
      const profile = getProfile(platform);
      if (!posting || !profile) continue;
      const picked = pickMedia(media, platform, profile, this._adapters.get(platform)?.mediaFormats);
      const choices = input.variants.find((v) => v.integrationId === id)?.settings ?? {};
      out.set(id, await posting.check({ organizationId, integrationId: id }, choices, 'info' in picked ? picked.info : []));
    }
    return out;
  }

  /** What the platform lets this account choose for a post now, for its posting screen (D-183). */
  async posting(organizationId: string, integrationId: string) {
    const [channel] = await this._repository.channels(organizationId, [integrationId]);
    if (!channel) throw new HttpException('This is not one of your channels.', 404);
    const posting = this._adapters.get(channel.platform)?.posting;
    if (!posting) throw new HttpException('This channel has nothing to choose before a post.', 404);
    return posting.options({ organizationId, integrationId });
  }

  /** Runs every check again on the server; nothing is written unless all of them pass. */
  async schedule(organizationId: string, userId: string, input: ScheduleInput): Promise<ScheduleResult> {
    const plan = await this.check(organizationId, input, true);
    if (!plan.ok || !plan.schedule) return { plan, created: null };
    const tooLate = this._limits.dateProblem(organizationId, plan.schedule.dueAt);
    if (tooLate) return { plan: { ...plan, ok: false, problems: [tooLate] }, created: null };
    // the workspace's cap for the day (D-193): one post per channel this goes to
    const overCap = await this._limits.postsProblem(organizationId, plan.variants.length);
    if (overCap) return { plan: { ...plan, ok: false, problems: [overCap] }, created: null };
    const created = await this._repository.create(organizationId, userId, plan.schedule, plan.variants, input.masterCaption);
    if (!created) {
      return { plan: { ...plan, ok: false, problems: ['This post is already scheduled on one of these channels at that time.'] }, created: null };
    }
    return { plan, created };
  }

  /** Channels for the Schedule screen; `canPublish` comes from the registered adapters, so the screen keeps no platform list. */
  async channels(organizationId: string) {
    const rows = await this._repository.channels(organizationId);
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      picture: c.picture,
      platform: c.platform,
      platformName: this._adapters.displayName(c.platform),
      canPublish: !!this._adapters.get(c.platform),
      // the formats with media its publisher takes, and whether the platform has a posting screen of its own
      mediaFormats: this._adapters.get(c.platform)?.mediaFormats ?? [],
      posting: !!this._adapters.get(c.platform)?.posting,
      ownPosts: !!this._adapters.get(c.platform)?.recent,
      ready: !c.disabled && !c.refreshNeeded && !c.inBetweenSteps,
      seenBy: seenByNote(c.platform),
      // the fold for the preview, only where the profile has a sourced value
      fold: { chars: getProfile(c.platform)?.caption.foldChars?.value ?? null, lines: getProfile(c.platform)?.caption.foldLines?.value ?? null },
    }));
  }

  /** What became of the invitations of a post that is out, asked at the platform now (D-200). */
  async collaborators(organizationId: string, targetId: string) {
    const target = await this._repository.externalPost(organizationId, targetId);
    const collaborators = target && this._adapters.get(target.integration.providerIdentifier)?.collaborators;
    if (!target?.externalId || !collaborators) throw new HttpException('This post has no invitations to look at.', 404);
    const { id: at, postId, integrationId, idempotencyKey, approvedContentHash, externalId } = target;
    try {
      return await collaborators.statuses({ targetId: at, organizationId, integrationId, postId, idempotencyKey, approvedContentHash, externalId });
    } catch (e) {
      this.logger.warn(`Reading the invitations failed: ${e instanceof Error ? e.message : String(e)}`);
      throw new HttpException(`${this._adapters.displayName(target.integration.providerIdentifier)} did not say what became of the invitations. Try again in a minute.`, 502);
    }
  }

  /** The latest posts of an account, made here or not, asked at the platform, kept in memory for 30 seconds and stored nowhere (D-209). */
  async ownPosts(organizationId: string, integrationId: string) {
    const [channel] = await this._repository.channels(organizationId, [integrationId]);
    const recent = channel && this._adapters.get(channel.platform)?.recent;
    if (!recent) throw new HttpException('This channel has no posts to show here.', 404);
    const now = Date.now();
    for (const [key, { until }] of this._ownPosts) if (until <= now) this._ownPosts.delete(key);
    // the answer that is still on its way is shared too, so a held-down button asks the platform once
    const asked = this._ownPosts.get(channel.id) ?? { until: now + OWN_POSTS_MS, posts: recent({ organizationId, integrationId }) };
    this._ownPosts.set(channel.id, asked);
    try {
      return await asked.posts;
    } catch (e) {
      this._ownPosts.delete(channel.id);
      this.logger.warn(`Reading the posts of an account failed: ${e instanceof Error ? e.message : String(e)}`);
      const name = this._adapters.displayName(channel.platform);
      const f = classifyThrown(e, name);
      throw new HttpException(f.reconnect ? `${f.reason} Reconnect your ${name} account, then try again.` : `${name} did not give the posts of this account. Try again in a minute.`, 502);
    }
  }

  async list(organizationId: string) {
    const rows = await this._repository.list(organizationId);
    return rows.map((r) => {
      const fields = (r.variant.fields ?? {}) as Record<string, unknown>;
      const last = r.attempts[0];
      // waiting for another try, not for its first one
      const waitsForRetry = (CLAIMABLE_STATES as readonly string[]).includes(r.state) && r.retryAt !== null;
      return {
        id: r.id,
        postId: r.postId,
        state: r.state,
        platform: r.integration.providerIdentifier,
        platformName: this._adapters.displayName(r.integration.providerIdentifier),
        account: { name: r.integration.name, picture: r.integration.picture },
        caption: typeof fields.caption === 'string' ? fields.caption : '',
        // the people invited to share the post
        collaborators: this._adapters.get(r.integration.providerIdentifier)?.collaborators?.names(r.post.settings) ?? [],
        dueAt: r.dueAt?.toISOString() ?? null,
        localTime: r.localTime,
        timeZone: r.timeZone,
        permalink: r.permalink,
        verifiedAt: r.verifiedAt?.toISOString() ?? null,
        costUsd: Number(r.variant.costEstimateUsd ?? 0),
        reason: last?.reason ?? null,
        // an earlier try reached the platform or may have (AR-2.13)
        mayBeLive: !!r.externalId || r._count.attempts > 0,
        // by itself after an error, or now because the owner pressed retry: Retry sets the try count back to zero
        retry: waitsForRetry ? this.retryKind(r.attemptCount) : null,
      };
    });
  }

  private retryKind(attemptCount: number): 'automatic' | 'now' {
    return attemptCount > 0 ? 'automatic' : 'now';
  }

  /** Estimated platform spend for posts due this calendar month (UTC), per platform. */
  async monthCost(organizationId: string, now = new Date()) {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const byPlatform = await this._repository.cost(organizationId, from, to);
    const totalUsd = Math.round(Object.values(byPlatform).reduce((a, b) => a + b, 0) * 10_000) / 10_000;
    return { from, to, totalUsd, byPlatform };
  }
}
