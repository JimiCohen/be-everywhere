import { getProfile } from '../profiles';
import type { PlatformProfile } from '../profiles/profile.schema';
import { rulePrefix, strategyFor } from '../profiles/strategy';
import { approvalHash, approvedContentOf } from '../publishing/approval';
import { InvalidScheduleError, isIanaTimeZone, scheduleFor, type Schedule } from '../publishing/wall-clock';
import { estimatePostCostUsd, validateVariant } from '../validators/validate';
import type { Change, Issue, VariantInput, VoiceRules } from '../validators/types';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Schedule flow: the owner writes (or adapts, Phase 2b) each platform's text,
 * sees the checks and the price, approves each version and presses Schedule.
 * The approval (AR-5.3) is bound to a hash of exactly the post row PostOnce
 * stores, and Schedule refuses a version whose text no longer matches it.
 * Text only: posting media is not wired to the publishers yet (D-093).
 */

/** What the upstream post row stores besides the text; the hash covers them too. */
export const POST_IMAGE = '[]';
export const POST_SETTINGS = '{}';
const FORMAT = 'text' as const;
/** product policy, not a platform limit: leave the reconciler a minute to claim it */
const MIN_LEAD_MS = 60_000;

export interface ScheduleChannel {
  id: string;
  /** upstream provider identifier */
  platform: string;
  name: string;
  disabled: boolean;
  refreshNeeded: boolean;
  inBetweenSteps: boolean;
}

export interface ScheduleInput {
  /** YYYY-MM-DDTHH:mm in `timeZone` */
  localTime: string;
  timeZone: string;
  variants: {
    integrationId: string;
    caption: string;
    confirmations: string[];
    /** the content hash the owner approved (AR-5.3); must equal the hash of this caption */
    approvedHash?: string;
    /** the owner locked this version against regeneration */
    locked?: boolean;
  }[];
  /** the master caption the versions were adapted from (Phase 2b) */
  masterCaption?: string;
  /** media picked for the master post; scheduling media is not supported yet (D-093) */
  mediaIds?: string[];
}

export interface PlannedVariant {
  integrationId: string;
  platform: string;
  channelName: string;
  format: typeof FORMAT;
  profileVersion: number;
  caption: string;
  locked: boolean;
  issues: Issue[];
  changes: Change[];
  /** rule IDs that asked for the owner's yes and got it */
  confirmed: string[];
  /** rule IDs that still need the owner's yes */
  unconfirmed: string[];
  /** publishing plus the one read that verifies the permalink, from the profile's pricing */
  costUsd: number;
  contentHash: string;
  ok: boolean;
}

export interface SchedulePlan {
  ok: boolean;
  schedule: Schedule | null;
  /** plain-words reasons that are not about one variant's text */
  problems: string[];
  variants: PlannedVariant[];
}

export interface PlanContext {
  now: Date;
  /** a live publish adapter exists for the platform */
  canPublish: (platform: string) => boolean;
  voice: VoiceRules;
  profile?: (platform: string) => PlatformProfile | undefined;
  /** accounts known per platform from the handle map (ALL-3); null = no map, so handles are asked about */
  knownHandles?: (platform: string) => Set<string> | null;
  /** Schedule, not Check: every variant must carry the owner's approval of exactly this text (AR-5.3) */
  requireApproval?: boolean;
}

export function planSchedule(input: ScheduleInput, channels: ScheduleChannel[], ctx: PlanContext): SchedulePlan {
  const problems: string[] = [];
  const profileOf = ctx.profile ?? getProfile;

  let schedule: Schedule | null = null;
  if (!isIanaTimeZone(input.timeZone)) problems.push(`"${input.timeZone}" is not a time zone ${BRAND.name} knows. Pick one like Europe/London.`);
  else {
    try {
      schedule = scheduleFor(input.localTime, input.timeZone);
      if (schedule.dueAt.getTime() < ctx.now.getTime() + MIN_LEAD_MS) problems.push('That time has already passed. Pick a time at least a minute from now.');
    } catch (e) {
      if (!(e instanceof InvalidScheduleError)) throw e;
      problems.push(e.message);
    }
  }

  if (!input.variants.length) problems.push('Pick at least one channel.');
  if (input.mediaIds?.length)
    problems.push(`${BRAND.name} cannot post pictures or video yet, so it will not schedule this post. Remove the media to schedule the text.`);
  const byId = new Map(channels.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const usable: { channel: ScheduleChannel; profile: PlatformProfile; v: ScheduleInput['variants'][number] }[] = [];
  for (const v of input.variants) {
    const channel = byId.get(v.integrationId);
    if (!channel) {
      problems.push('One of the channels is not one of your channels.');
      continue;
    }
    if (seen.has(channel.id)) {
      problems.push(`${channel.name} is in this post twice.`);
      continue;
    }
    seen.add(channel.id);
    const profile = profileOf(channel.platform);
    if (!profile || !ctx.canPublish(channel.platform) || !profile.formats[FORMAT]) {
      problems.push(`${BRAND.name} cannot publish to ${channel.name} yet.`);
      continue;
    }
    if (channel.disabled) problems.push(`${channel.name} is turned off. Turn it on first.`);
    else if (channel.refreshNeeded || channel.inBetweenSteps) problems.push(`${channel.name} needs you to sign in again. Reconnect it first.`);
    usable.push({ channel, profile, v });
  }

  const variants = usable.map(({ channel, profile, v }) => {
    const siblings = usable.filter((o) => o.channel.id !== channel.id).map((o) => ({ platform: o.channel.platform, caption: o.v.caption }));
    const variant: VariantInput = { platform: channel.platform, format: FORMAT, caption: v.caption, fields: {}, media: [], options: {} };
    const report = validateVariant(variant, {
      profile,
      rulePrefix: rulePrefix(channel.platform),
      strategy: strategyFor(channel.platform),
      voice: ctx.voice,
      siblings,
      // ALL-5 duplicate history is not stored yet (D-076): the check starts empty
      recentHashes: new Set(),
      knownHandles: ctx.knownHandles ? ctx.knownHandles(channel.platform) : null,
    });
    const issues = [...report.issues];
    if (report.changes.length) {
      // AR-0.2: the approved text must be the text that posts, so PostOnce shows the change and the owner makes it
      issues.push({
        ruleId: 'AR-0.2',
        severity: 'block',
        message: `${BRAND.name} would change this text before posting: ${report.changes.map((c) => c.description).join(' ')} Make the change yourself, then schedule.`,
      });
    }
    const contentHash = approvalHash(approvedContentOf({ content: v.caption, image: POST_IMAGE, settings: POST_SETTINGS }));
    if (v.approvedHash !== undefined || ctx.requireApproval) {
      if (!v.approvedHash) issues.push({ ruleId: 'AR-5.3', severity: 'block', message: 'Approve this version first.' });
      else if (v.approvedHash !== contentHash)
        issues.push({ ruleId: 'AR-5.3', severity: 'block', message: 'This text changed after you approved it. Read it and approve it again.' });
    }
    const asked = [...new Set(issues.filter((i) => i.severity === 'confirm').map((i) => i.ruleId))];
    const confirmed = asked.filter((id) => v.confirmations.includes(id));
    const unconfirmed = asked.filter((id) => !v.confirmations.includes(id));
    const costUsd = round(estimatePostCostUsd(variant, profile) + (profile.pricingUsd?.read?.value ?? 0));
    return {
      integrationId: channel.id,
      platform: channel.platform,
      channelName: channel.name,
      format: FORMAT,
      profileVersion: profile.profileVersion,
      caption: v.caption,
      locked: !!v.locked,
      issues,
      changes: report.changes,
      confirmed,
      unconfirmed,
      costUsd,
      contentHash,
      ok: !issues.some((i) => i.severity === 'block') && !unconfirmed.length,
    };
  });

  return { ok: !problems.length && !!variants.length && variants.every((v) => v.ok), schedule, problems, variants };
}

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;
