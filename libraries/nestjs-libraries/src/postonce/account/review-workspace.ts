import { randomUUID } from 'crypto';
import { BRAND } from '../branding/branding';

/**
 * The workspace of a platform's reviewer (D-208). Its ID says what it is and the day it was made, so it needs
 * no column, and nothing but `postonce:review-account` makes one. It is shut unless POSTONCE_REVIEW_WORKSPACE
 * opens it: `<workspace id>;facebook,instagram,threads;2027-02-28`. A missing or wrong setting leaves it shut,
 * and the setting can open no other workspace.
 */
type Env = Record<string, string | undefined>;

/** The platforms a reviewer's workspace can be opened for, by provider identifier. */
export const REVIEW_PLATFORMS: readonly string[] = ['facebook', 'instagram', 'threads'];
/** The last day may be this many days after the day the account was made, and no later. */
export const REVIEW_DAYS = 60;
export const REVIEW_PREFIX = 'review-';

const DAY = 24 * 60 * 60 * 1000;
const ID = /^review-(\d{4})(\d{2})(\d{2})-[0-9a-f-]{36}$/;

export const REVIEW_CLOSED = `This review account is closed. Write to ${BRAND.contactEmail} if you still need it.`;
export const REVIEW_ALONE = 'A review account has no team. Nobody was invited.';

export const isReviewWorkspace = (organizationId: string): boolean => organizationId.startsWith(REVIEW_PREFIX);

export const newReviewId = (now = new Date()): string => `${REVIEW_PREFIX}${now.toISOString().slice(0, 10).replace(/-/g, '')}-${randomUUID()}`;

/** Midnight UTC of a day written YYYY-MM-DD, or null when there is no such day. */
const dayOf = (text: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const day = new Date(`${text}T00:00:00Z`);
  return !isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text ? day : null;
};

/** What the review workspace is open for and until when (its last day is included, in UTC), or null: shut. */
export const openReview = (organizationId: string, env: Env, now = new Date()): { platforms: string[]; until: Date } | null => {
  const parts = env.POSTONCE_REVIEW_WORKSPACE?.trim().split(';') ?? [];
  const made = ID.exec(organizationId);
  if (parts.length !== 3 || !made || parts[0].trim() !== organizationId) return null;
  const platforms = parts[1].split(',').map((platform) => platform.trim());
  const madeOn = dayOf(`${made[1]}-${made[2]}-${made[3]}`);
  const last = dayOf(parts[2].trim());
  if (!madeOn || !last || !platforms.every((platform) => REVIEW_PLATFORMS.includes(platform))) return null;
  if (last.getTime() - madeOn.getTime() > REVIEW_DAYS * DAY) return null;
  const until = new Date(last.getTime() + DAY);
  return now < until ? { platforms, until } : null;
};

/**
 * D-194, D-208: the workspaces anything is still done for, as a Prisma filter: not suspended, and of the review
 * workspaces only the one that is open now. A filter, so what a shut one left behind takes no place in a list.
 */
export const workspaceRuns = (env: Env, now = new Date()) => {
  const open = env.POSTONCE_REVIEW_WORKSPACE?.split(';')[0].trim() ?? '';
  return { suspendedAt: null, OR: [{ id: { not: { startsWith: REVIEW_PREFIX } } }, ...(openReview(open, env, now) ? [{ id: open }] : [])] };
};

/** The sentence for a post meant for after the review workspace's last day, or null when the time is fine. */
export const afterReview = (organizationId: string, dueAt: Date, env: Env, now = new Date()): string | null => {
  if (!isReviewWorkspace(organizationId)) return null;
  const open = openReview(organizationId, env, now);
  if (!open) return REVIEW_CLOSED;
  const last = new Date(open.until.getTime() - DAY).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return dueAt < open.until ? null : `This review account is open until ${last}. Pick an earlier time.`;
};

/** True when someone's review workspace is shut: they are signed in to nothing. */
export const reviewClosed = (workspaces: { id: string }[], env: Env, now = new Date()): boolean =>
  workspaces.some((w) => isReviewWorkspace(w.id) && !openReview(w.id, env, now));

/** A reviewer reaches their own workspace and no other, whatever the database says. */
export const reviewOnly = <T extends { id: string }>(workspaces: T[]): T[] => {
  const own = workspaces.filter((w) => isReviewWorkspace(w.id));
  return own.length ? own : workspaces;
};
