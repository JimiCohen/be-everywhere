/** View model of the PostOnce compose and schedule screen (Phase 5 and 2b, AR-5.3, X-7). Plain words; no em dashes. */
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export interface ScheduleChannelItem {
  id: string;
  name: string;
  picture: string | null;
  platform: string;
  platformName: string;
  canPublish: boolean;
  ready: boolean;
  /** who sees posts made there, while that is not everyone (AR-3.6) */
  seenBy: string | null;
  /** where the platform hides the rest behind "more", from the profile; null when no source gives one */
  fold: Fold;
  /** the kinds of media that can be posted there; none = text only */
  mediaFormats: string[];
  /** the platform asks for choices on a posting screen of its own (D-183) */
  posting: boolean;
  /** the platform lists the posts of the account (D-209) */
  ownPosts: boolean;
  /** and their numbers (D-228) */
  bestPosts: boolean;
}

export interface Fold {
  chars: number | null;
  lines: number | null;
}

export interface PlanIssue {
  ruleId: string;
  severity: 'block' | 'confirm' | 'warn';
  message: string;
}

export interface PlannedVariant {
  integrationId: string;
  channelName: string;
  caption: string;
  /** the files that will post, as the platform gets them */
  media: PreviewMedia[];
  issues: PlanIssue[];
  changes: { ruleId: string; description: string }[];
  confirmed: string[];
  unconfirmed: string[];
  costUsd: number;
  contentHash: string;
  ok: boolean;
}

export interface PreviewMedia {
  mediaId: string;
  kind: 'image' | 'video';
  url: string;
}

export interface SchedulePlan {
  ok: boolean;
  problems: string[];
  variants: PlannedVariant[];
}

export interface ScheduledItem {
  id: string;
  /** its row in the calendar */
  postId: string;
  state: string;
  platformName: string;
  account: { name: string; picture: string | null };
  caption: string;
  dueAt: string | null;
  localTime: string | null;
  timeZone: string | null;
  permalink: string | null;
  /** the people invited to share the post, without @ */
  collaborators: string[];
  costUsd: number;
  reason: string | null;
  /** waiting for another try: by itself after an error, or now because the owner pressed retry */
  retry: 'automatic' | 'now' | null;
  /** an earlier try reached the platform or may have, whatever happens now */
  mayBeLive: boolean;
  /** nobody has begun to send it, so it can still be changed (D-226) */
  canChange: boolean;
}

export interface PickedFile {
  id: string;
  path: string;
}

/** A waiting post as it was written, opened to be changed (D-226). */
export interface PostContent {
  integrationId: string;
  localTime: string | null;
  timeZone: string | null;
  caption: string;
  locked: boolean;
  settings: Record<string, unknown> | null;
  media: PickedFile[];
  /** a file or a choice of it is not on file any more */
  incomplete: boolean;
}

/** A post that is written and not scheduled (D-226). */
export interface SavedDraft {
  id: string;
  /** when it was last saved */
  savedAt: string;
  masterCaption: string;
  localTime: string;
  timeZone: string;
  media: PickedFile[];
  missingFiles: number;
  variants: {
    integrationId: string;
    name: string;
    platformName: string;
    connected: boolean;
    caption: string;
    settings: Record<string, unknown> | null;
    locked: boolean;
  }[];
}

/** One row of a table of posts, as the server read it (D-226). */
export interface TableRow {
  row: number;
  when: string;
  channels: string[];
  caption: string;
  errors: string[];
  notes: string[];
}

/** As the server passes on the platform's answer about one invitation. */
export interface CollaboratorStatus {
  name: string;
  status: 'accepted' | 'waiting' | 'not_listed';
}

export type VariantStatus = 'ready' | 'needs_confirmation' | 'needs_attention';

/** One channel's adapted version, as /postonce/compose/adapt returns it. */
export interface ComposedVariant {
  integrationId: string;
  format: string;
  status: VariantStatus;
  caption: string;
  issues: PlanIssue[];
  explanation: string[];
  fidelity: { ok: boolean; unchecked: boolean; findings: { kind: string; text: string }[] } | null;
  attempts: number;
  media: PreviewMedia[];
}

export interface Draft {
  selected: boolean;
  caption: string;
  confirmations: string[];
  /** the choices on the platform's posting screen; absent until one is made (D-183) */
  settings?: Record<string, unknown>;
  /** kept as it is when the others are written again */
  locked: boolean;
  /** the content hash the owner approved (AR-5.3) */
  approvedHash: string | null;
  /** the last version the engine wrote for this channel */
  generated: ComposedVariant | null;
}

export const emptyDraft = (): Draft => ({ selected: false, caption: '', confirmations: [], locked: false, approvedHash: null, generated: null });

/** A text edit keeps the approval only when the text is unchanged (AR-5.3). */
export const withCaption = (draft: Draft, caption: string): Draft =>
  caption === draft.caption ? draft : { ...draft, caption, approvedHash: null };

/** A choice on the posting screen is part of what was approved, so changing one asks for a new approval (AR-5.3). */
export const withSettings = (draft: Draft, settings: Record<string, unknown>): Draft => ({ ...draft, settings, approvedHash: null });

/** Named before Schedule refuses it: the picked channels that take text only while the post has media (AR-0.3). */
export function textOnlyNote(channels: ScheduleChannelItem[]): string | null {
  const names = channels.filter((c) => !c.mediaFormats.length).map((c) => c.name);
  if (!names.length) return null;
  const list = [names.slice(0, -1).join(', '), names[names.length - 1]].filter(Boolean).join(' and ');
  return `${BRAND.name} cannot post pictures or video to ${list} yet. Take ${names.length > 1 ? 'those channels' : 'that channel'} out of this post, or remove the media.`;
}

/** Approved, and the approval is for the content the last check saw. */
export const approvedNow = (draft: Draft, planned: { contentHash: string } | undefined) =>
  !!planned && !!draft.approvedHash && draft.approvedHash === planned.contentHash;

export const VARIANT_STATUS_LABELS: Record<VariantStatus, string> = {
  ready: 'Ready',
  needs_confirmation: 'Ready once you say yes',
  needs_attention: 'Needs a fix from you',
};
export const variantStatusLabel = (s: VariantStatus) => VARIANT_STATUS_LABELS[s] ?? s;

/** Text before the fold and the rest; nothing is dropped. */
export function foldPreview(caption: string, fold: Fold): { visible: string; hidden: string } {
  let cut = caption.length;
  if (fold.lines) {
    let at = -1;
    for (let n = 0; n < fold.lines; n++) {
      at = caption.indexOf('\n', at + 1);
      if (at < 0) break;
    }
    if (at >= 0) cut = Math.min(cut, at);
  }
  if (fold.chars) {
    const chars = [...caption];
    if (chars.length > fold.chars) cut = Math.min(cut, chars.slice(0, fold.chars).join('').length);
  }
  return { visible: caption.slice(0, cut), hidden: caption.slice(cut) };
}

/**
 * The body for /postonce/compose/adapt: `only` writes that one channel; otherwise every unlocked channel
 * whose text is empty or still the engine's own, so text the owner wrote by hand is kept.
 */
export function adaptRequest(drafts: Record<string, Draft>, masterCaption: string, mediaIds: string[], only?: string) {
  return {
    masterCaption,
    mediaIds,
    channels: Object.entries(drafts)
      .filter(([, d]) => d.selected)
      .map(([integrationId, d]) => ({
        integrationId,
        regenerate: only ? integrationId === only : !d.locked && (!d.caption.trim() || d.caption === d.generated?.caption),
        caption: d.caption,
      })),
  };
}

/**
 * What the screen says about writing (D-161). A version for each channel is
 * promised only while the AI that writes them is switched on. `undefined` is
 * "not known yet": the line that holds either way, and no hint.
 */
export const composeWords = (written: boolean | undefined) => ({
  intro: written
    ? 'Write your post once and pick channels. Each channel gets its own version. Read each one, approve it, then schedule.'
    : 'Pick channels and write a version for each one. Read each one, approve it, then schedule.',
  placeholder: written
    ? 'Write it once. Each channel gets its own version.'
    : written === false
    ? "Not needed yet. Write each channel's text in its own box below."
    : '',
});

/** A post of the Calendar that is out: also one that reads as failed because a comment under it failed (D-214). */
export const wentOut = (post: { state?: string | null; releaseId?: string | null } | undefined): boolean =>
  post?.state === 'PUBLISHED' || (post?.state === 'ERROR' && !!post.releaseId);

/** A failed post of the Calendar without an ID of the platform: nothing proves that it is out, and nothing that it is not (D-216). */
export const mayBeOut = (post: { state?: string | null; releaseId?: string | null } | undefined): boolean =>
  post?.state === 'ERROR' && !post.releaseId;

export const STATE_LABELS: Record<string, string> = {
  draft: 'Not scheduled',
  scheduled: 'Scheduled',
  preflight_passed: 'Scheduled, checks passed',
  publishing: 'Posting now',
  processing: 'The platform is still processing it',
  published: 'Posted, checking it is live',
  verified: 'Live',
  failed: 'Did not go out',
  needs_attention: 'Needs a check',
  manual_pending: 'Waiting for you to post it',
  done_manually: 'You posted it',
  skipped: 'Will not be sent',
};

export const stateLabel = (state: string) => STATE_LABELS[state] ?? state;

const WAITING_STATES = ['scheduled', 'preflight_passed'];

/** A post can be called off until it starts going out (D-171). The server decides again. */
export const canCancel = (item: ScheduledItem) => WAITING_STATES.includes(item.state);

/** Asked before a cancel, which cannot be undone. */
export const cancelConfirm = (item: ScheduledItem) => ({
  message: item.mayBeLive
    ? `${BRAND.name} will not try again. This cannot be undone. An earlier try may already be live, and cancelling does not remove it, so check ${item.platformName} before you write it again.`
    : `${BRAND.name} will not send this ${item.platformName} post. This cannot be undone. To post it after all, write it again.`,
  yes: 'Yes, cancel it',
  no: 'No, keep it',
});

/** The platform can say what became of the invitations once the post is seen live. */
export const invitationsToAsk = (item: ScheduledItem) => item.state === 'verified' && item.collaborators.length > 0;

/** One invitation in plain words. */
export function collaboratorWords({ name, status }: CollaboratorStatus, platformName: string): string {
  if (status === 'accepted') return `@${name} accepted. The post is on their profile too.`;
  if (status === 'waiting') return `@${name} is invited and has not accepted yet.`;
  return `${platformName} shows no invitation for @${name}. They may have declined it, or they do not allow it.`;
}

const MOVING_STATES = ['publishing', 'processing', 'published'];
const SOON_MS = 2 * 60_000;
const REFRESH_SOON_MS = 5_000;
const REFRESH_WAITING_MS = 60_000;

/**
 * The line under a post in the list (D-163): why it is not live and where the
 * person can act on it. A reason left over from an earlier try is not shown
 * for a post that is waiting, going out or live.
 */
export function rowNote(item: ScheduledItem): { text: string; link?: { href: string; label: string } } | null {
  const href = `/postonce/failures?target=${encodeURIComponent(item.id)}`;
  if (item.state === 'failed') {
    return { text: item.reason ?? `${BRAND.name} has no reason from ${item.platformName}.`, link: { href, label: 'Retry, move or skip it in Failures' } };
  }
  if (item.state === 'needs_attention') {
    return { text: item.reason ?? `${BRAND.name} cannot tell whether this post is live.`, link: { href, label: 'Check it in Failures' } };
  }
  if (WAITING_STATES.includes(item.state) && item.retry === 'automatic') {
    return { text: `${item.reason ? `${item.reason} ` : ''}${BRAND.name} is trying again by itself.` };
  }
  // the reason on file is from the try before the owner's retry, so it is not repeated
  if (WAITING_STATES.includes(item.state) && item.retry === 'now') return { text: `${BRAND.name} is trying again now.` };
  if (item.state === 'skipped' && item.mayBeLive) {
    return { text: `An earlier try may already be live. Check ${item.platformName} before you write it again.` };
  }
  return null;
}

/**
 * How often the list reloads itself, in milliseconds (0: never). Every few
 * seconds while a post is about to go out, going out or being checked; once a
 * minute while one only waits for a later time; not at all when nothing can change.
 */
export function listRefreshMs(items: ScheduledItem[] | undefined, now: Date): number {
  const waiting = (items ?? []).filter((i) => WAITING_STATES.includes(i.state));
  const soon = waiting.some((i) => i.retry || !i.dueAt || Date.parse(i.dueAt) - now.getTime() <= SOON_MS);
  if (soon || (items ?? []).some((i) => MOVING_STATES.includes(i.state))) return REFRESH_SOON_MS;
  return waiting.length ? REFRESH_WAITING_MS : 0;
}

/** Prices are fractions of a cent apart ($0.015 against $0.20), so show up to three decimals. */
export function formatUsd(usd: number): string {
  if (!usd) return 'Free';
  const fixed = usd.toFixed(3);
  return `$${fixed.endsWith('0') ? usd.toFixed(2) : fixed}`;
}

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** A table to start from, with the person's own first channel that takes text. */
export function exampleTable(channels: ScheduleChannelItem[]): string {
  const channel = channels.find((c) => c.canPublish && !c.posting) ?? channels[0];
  const name = channel ? `${channel.platformName}: ${channel.name}` : 'Mastodon: your account';
  const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const cell = (text: string) => `"${text.replace(/"/g, '""')}"`;
  return `date,time,channel,text\r\n${day},09:30,${cell(name)},${cell('Write your text here, commas included.')}\r\n`;
}

/** The next full hour in `timeZone`, as the wall-clock value a datetime-local input takes. */
export function defaultLocalTime(now: Date, timeZone: string): string {
  const next = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000 + 3_600_000);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(next)
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The request body for check and schedule: only selected channels, text exactly as typed, with the approval. */
export function buildRequest(
  drafts: Record<string, Draft>,
  localTime: string,
  timeZone: string,
  master: { masterCaption: string; mediaIds: string[]; draftId?: string; draftSeen?: string }
) {
  return {
    localTime,
    timeZone,
    masterCaption: master.masterCaption,
    mediaIds: master.mediaIds,
    ...(master.draftId ? { draftId: master.draftId, draftSeen: master.draftSeen } : {}),
    variants: Object.entries(drafts)
      .filter(([, d]) => d.selected)
      .map(([integrationId, d]) => ({
        integrationId,
        caption: d.caption,
        confirmations: d.confirmations,
        ...(d.settings ? { settings: d.settings } : {}),
        ...(d.approvedHash ? { approvedHash: d.approvedHash } : {}),
        locked: d.locked,
      })),
  };
}

/** The body that saves a draft: what is typed, without a yes or an approval, which are given when it is scheduled (D-226). */
export const draftRequest = (drafts: Record<string, Draft>, localTime: string, timeZone: string, master: { masterCaption: string; mediaIds: string[]; seen?: string }) => ({
  localTime,
  timeZone,
  ...master,
  variants: Object.entries(drafts)
    .filter(([, d]) => d.selected)
    .map(([integrationId, d]) => ({ integrationId, caption: d.caption, ...(d.settings ? { settings: d.settings } : {}), locked: d.locked })),
});

/** The versions of a saved draft as the screen edits them; a channel that is not connected any more is left out, and `openedNote` says so. */
export const draftsOf = (saved: SavedDraft): Record<string, Draft> =>
  Object.fromEntries(
    saved.variants
      .filter((v) => v.connected)
      .map((v) => [v.integrationId, { ...emptyDraft(), selected: true, caption: v.caption, locked: v.locked, ...(v.settings ? { settings: v.settings } : {}) }])
  );

/** What is missing from a draft that is opened, or null. */
export function openedNote(saved: SavedDraft): string | null {
  const gone = saved.variants.filter((v) => !v.connected).map((v) => `${v.platformName} · ${v.name}`);
  const notes = [
    ...(gone.length ? [`Not connected any more, so left out: ${gone.join(', ')}.`] : []),
    ...(saved.missingFiles ? [`${saved.missingFiles === 1 ? 'A file' : `${saved.missingFiles} files`} of this draft ${saved.missingFiles === 1 ? 'is' : 'are'} not in your library any more.`] : []),
  ];
  return notes.length ? notes.join(' ') : null;
}

/** Why a draft has to be opened before it can be scheduled, or null when its text can be approved in the list (D-226). */
export function openFirst(saved: SavedDraft, plan: SchedulePlan | undefined): string | null {
  const note = openedNote(saved);
  if (note) return `${note} Open it to fix that.`;
  if (!saved.variants.length) return 'Pick a channel for it first. Open it to do that.';
  if (saved.media.length) return 'It has pictures or a video. Open it to see them before you approve.';
  if (!plan) return null;
  if (plan.variants.some((v) => v.unconfirmed.length)) return 'It asks you a question first. Open it, press Check and answer there.';
  return plan.ok ? null : 'Open it to fix that.';
}

export const totalUsd = (plan: SchedulePlan | null) =>
  Math.round((plan?.variants.reduce((a, v) => a + v.costUsd, 0) ?? 0) * 10_000) / 10_000;
