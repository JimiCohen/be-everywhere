import { PROVEN_ON_LIVE } from '../publishing/live-platforms';
import { isReviewWorkspace, openReview } from './review-workspace';

/**
 * The one settings file for what a workspace may do (D-193).
 * It applies to every workspace except the owner's, named by POSTONCE_OWNER_WORKSPACE_ID.
 * With that setting missing, no workspace is the owner's and the caps hold for all of them.
 */
export const WORKSPACE_LIMITS = {
  /** Connected channels at one time. */
  channels: 5,
  /** Posts scheduled per UTC day, one per channel a post goes to. */
  postsPerDay: 20,
  /** Files: off until storage has a quota per workspace. Posts are text only meanwhile. */
  uploads: false,
  /** Platforms that cannot be connected, by provider identifier: the site pays these per post. */
  platformsOff: ['x'],
  /** The public API and MCP: off, because posts made there are not counted by the caps above (D-196). */
  publicApi: false,
  /** Autopost: off for the same reason, and it spends AI credit. */
  autopost: false,
} as const;

export type WorkspaceLimits = {
  channels: number;
  postsPerDay: number;
  uploads: boolean;
  platformsOff: readonly string[];
  publicApi: boolean;
  autopost: boolean;
  /** With uploads on: how many files in all, deleted ones counted, and the bytes of one. */
  files?: number;
  fileSize?: number;
  /** The bytes of everything stored, versions included, and how many versions may be made. */
  storage?: number;
  versions?: number;
};

/** The workspace of a platform's reviewer (D-208), while its setting opens it: the same caps, and pictures and videos within a quota. The volume is shared with the owner, so the quota is small. */
export const REVIEW_LIMITS: WorkspaceLimits = { ...WORKSPACE_LIMITS, uploads: true, files: 20, fileSize: 50 * 1024 * 1024, storage: 200 * 1024 * 1024, versions: 60 };
/** The same workspace while it is shut. */
export const REVIEW_SHUT: WorkspaceLimits = { ...WORKSPACE_LIMITS, channels: 0, postsPerDay: 0 };

type Env = Record<string, string | undefined>;

/** The bytes a version takes, its cover included, as its row says (D-208, D-213). */
export const versionBytes = (probe: unknown): number => {
  const made = probe as { info?: { bytes?: number }; coverBytes?: number } | null | undefined;
  return (made?.info?.bytes ?? 0) + (made?.coverBytes ?? 0);
};

/** The caps of this workspace, or null for the owner's, which has none. */
export const limitsFor = (organizationId: string, env: Env): WorkspaceLimits | null => {
  if (isReviewWorkspace(organizationId)) return openReview(organizationId, env) ? REVIEW_LIMITS : REVIEW_SHUT;
  const owner = env.POSTONCE_OWNER_WORKSPACE_ID?.trim();
  return owner && owner === organizationId ? null : WORKSPACE_LIMITS;
};

/**
 * The platforms a capped workspace may connect (D-195): the ones proven to work on live, minus the ones
 * switched off above. Null for the owner's workspace, which may connect any.
 */
export const platformsFor = (organizationId: string, env: Env, proven: readonly string[] = PROVEN_ON_LIVE.map((entry) => entry.platform)): string[] | null => {
  const limits = limitsFor(organizationId, env);
  // D-208: a reviewer connects what has no proven post yet, which is what the review is for
  const open = isReviewWorkspace(organizationId) ? openReview(organizationId, env)?.platforms ?? [] : proven;
  return limits ? open.filter((platform) => !limits.platformsOff.includes(platform)) : null;
};

/** The largest file this workspace may send, in bytes; the platform-wide limits hold besides. */
export const fileSizeCap = (organizationId: string | undefined, env: Env): number => (organizationId && limitsFor(organizationId, env)?.fileSize) || Infinity;

export const COMPOSER_OFF = 'In this workspace posts are written on the Schedule screen. Nothing was saved here.';
export const PUBLIC_API_OFF = 'The API is not switched on for this workspace yet.';
export const AUTOPOST_OFF = 'Autopost is not switched on for this workspace yet.';
/** True when this workspace may use the public API and MCP. */
export const publicApiOn = (organizationId: string, env: Env): boolean => limitsFor(organizationId, env)?.publicApi !== false;
export const UPLOADS_OFF = 'Uploads are not switched on for this workspace yet. Posts are text only for now.';
export const tooManyFiles = (cap: number) => `This workspace can store up to ${cap} files, deleted ones included. Nothing was stored.`;
export const STORAGE_FULL = 'The storage of this workspace is used up. Nothing was stored.';
export const fileTooBig = (bytes: number) => `Files here can be up to ${bytes / 1024 / 1024} MB. Nothing was stored.`;
export const NO_REMAKE = 'In this workspace a finished version is not made again. Upload the file once more to change it.';
export const platformOff = (name: string) => `Connecting ${name} is not switched on for this workspace yet.`;
export const tooManyChannels = (cap: number) => `This workspace can connect up to ${cap} channels. Remove one before adding another.`;
export const tooManyPosts = (cap: number, already: number) =>
  `This workspace can schedule up to ${cap} posts a day, counted in UTC, and ${already} are already scheduled today. Try again tomorrow or choose fewer channels.`;
