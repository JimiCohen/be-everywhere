import { getProfile } from '../profiles';
import type { FormatId, PlatformProfile } from '../profiles/profile.schema';
import { rulePrefix, strategyFor } from '../profiles/strategy';
import { approvalHash, approvedContentOf } from '../publishing/approval';
import { InvalidScheduleError, isIanaTimeZone, scheduleFor, type Schedule } from '../publishing/wall-clock';
import { estimatePostCostUsd, validateVariant } from '../validators/validate';
import type { PostingChoices } from '../publishing/adapter';
import type { Change, Issue, VariantInput, VoiceRules } from '../validators/types';
import { pickMedia, type MediaPick, type MediaPreview, type MediaRow } from './media.pick';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Schedule flow: the owner writes (or adapts, Phase 2b) each platform's text,
 * sees the checks and the price, approves each version and presses Schedule.
 * The approval (AR-5.3) is bound to a hash of exactly the post row PostOnce
 * stores, and Schedule refuses a version that no longer matches it. Media goes
 * only to a platform whose publisher takes it (D-182); the others are text only (D-093).
 */

/** What the upstream post row stores besides the text when there is no media and nothing to choose; the hash covers them too. */
export const POST_IMAGE = '[]';
export const POST_SETTINGS = '{}';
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
    /** the choices made on the platform's own posting screen, as the browser sent them (D-183) */
    settings?: Record<string, unknown>;
    /** the content hash the owner approved (AR-5.3); must equal the hash of what will be stored */
    approvedHash?: string;
    /** the owner locked this version against regeneration */
    locked?: boolean;
  }[];
  /** the master caption the versions were adapted from (Phase 2b) */
  masterCaption?: string;
  /** media picked for the master post, in order */
  mediaIds?: string[];
  /** the draft this post was written in: it is gone once the post is scheduled (D-226) */
  draftId?: string;
  /** when that draft was last saved as the person read it: one that changed since is not scheduled */
  draftSeen?: string;
}

export interface PlannedVariant {
  integrationId: string;
  platform: string;
  channelName: string;
  format: FormatId;
  profileVersion: number;
  caption: string;
  /** what the owner sees before approving */
  media: MediaPreview[];
  /** as the upstream post row stores them */
  image: string;
  settings: string;
  /** the files and the choices as they were picked, kept so that the post can be opened again (D-226) */
  mediaIds: string[];
  choices: Record<string, unknown> | null;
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
  /** the formats with media its publisher takes; none = text only */
  mediaFormats?: (platform: string) => readonly FormatId[] | undefined;
  /** the kinds of account its connection lets in, when that is settled (D-200) */
  accountTypes?: (platform: string) => readonly string[] | undefined;
  /** why no file can be sent from here now, when that is so (D-210) */
  filesOff?: string | null;
  /** the picked media, in order, as far as the workspace has them */
  media?: MediaRow[];
  /** per channel ID: what the platform's posting screen makes of the choices (D-183) */
  posting?: Map<string, PostingChoices>;
  voice: VoiceRules;
  profile?: (platform: string) => PlatformProfile | undefined;
  /** accounts known per platform from the handle map (ALL-3); null = no map, so handles are asked about */
  knownHandles?: (platform: string) => Set<string> | null;
  /** Schedule, not Check: every variant must carry the owner's approval of exactly this content (AR-5.3) */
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
  const media = ctx.media ?? [];
  if (media.length !== (input.mediaIds?.length ?? 0)) problems.push('One of the media files is not in your library.');
  const byId = new Map(channels.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const usable: { channel: ScheduleChannel; profile: PlatformProfile; v: ScheduleInput['variants'][number]; picked: Exclude<MediaPick, { problem: string }> }[] = [];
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
    const takes = ctx.mediaFormats?.(channel.platform) ?? [];
    if (!profile || !ctx.canPublish(channel.platform) || !(profile.formats.text || takes.length)) {
      problems.push(`${BRAND.name} cannot publish to ${channel.name} yet.`);
      continue;
    }
    if (channel.disabled) problems.push(`${channel.name} is turned off. Turn it on first.`);
    else if (channel.refreshNeeded || channel.inBetweenSteps) problems.push(`${channel.name} needs you to sign in again. Reconnect it first.`);
    if (ctx.filesOff && (input.mediaIds?.length || !profile.formats.text)) {
      problems.push(`${channel.name}: ${ctx.filesOff}`);
      continue;
    }
    if (input.mediaIds?.length && !takes.length) {
      problems.push(`${BRAND.name} cannot post pictures or video to ${channel.name} yet. Take it out of this post, or remove the media.`);
      continue;
    }
    const picked = pickMedia(media, channel.platform, profile, takes);
    if ('problem' in picked) {
      problems.push(`${channel.name}: ${picked.problem}`);
      continue;
    }
    if (picked.format !== 'text' && !takes.includes(picked.format)) {
      problems.push(`${BRAND.name} cannot post this kind of media to ${channel.name} yet. Take it out of this post, or use other media.`);
      continue;
    }
    usable.push({ channel, profile, v, picked });
  }

  const variants = usable.map(({ channel, profile, v, picked }) => {
    const siblings = usable.filter((o) => o.channel.id !== channel.id).map((o) => ({ platform: o.channel.platform, caption: o.v.caption }));
    const posting = ctx.posting?.get(channel.id);
    const accountTypes = ctx.accountTypes?.(channel.platform);
    const variant: VariantInput = { platform: channel.platform, format: picked.format, caption: v.caption, fields: {}, media: picked.info, options: { captionOnly: true, ...(accountTypes ? { accountTypes } : {}) } };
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
    const issues = [...report.issues, ...(posting?.issues ?? [])];
    if (report.changes.length) {
      // AR-0.2: the approved text must be the text that posts, so PostOnce shows the change and the owner makes it
      issues.push({
        ruleId: 'AR-0.2',
        severity: 'block',
        message: `${BRAND.name} would change this text before posting: ${report.changes.map((c) => c.description).join(' ')} Make the change yourself, then schedule.`,
      });
    }
    // the platform's own file, without the library ID: upstream would swap a file with an ID for the library's
    const image = picked.preview.length
      ? JSON.stringify(picked.preview.map(({ url }, n) => ({ path: url, ...(picked.info[n].altText ? { alt: picked.info[n].altText } : {}) })))
      : POST_IMAGE;
    const settings = posting ? JSON.stringify(posting.settings) : POST_SETTINGS;
    const contentHash = approvalHash(approvedContentOf({ content: v.caption, image, settings }));
    if (v.approvedHash !== undefined || ctx.requireApproval) {
      if (!v.approvedHash) issues.push({ ruleId: 'AR-5.3', severity: 'block', message: 'Approve this version first.' });
      else if (v.approvedHash !== contentHash)
        issues.push({ ruleId: 'AR-5.3', severity: 'block', message: 'This version changed after you approved it. Read it and approve it again.' });
    }
    const asked = [...new Set(issues.filter((i) => i.severity === 'confirm').map((i) => i.ruleId))];
    const confirmed = asked.filter((id) => v.confirmations.includes(id));
    const unconfirmed = asked.filter((id) => !v.confirmations.includes(id));
    const costUsd = round(estimatePostCostUsd(variant, profile) + (profile.pricingUsd?.read?.value ?? 0));
    return {
      integrationId: channel.id,
      platform: channel.platform,
      channelName: channel.name,
      format: picked.format,
      profileVersion: profile.profileVersion,
      caption: v.caption,
      media: picked.preview,
      image,
      settings,
      mediaIds: input.mediaIds ?? [],
      choices: v.settings ?? null,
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
