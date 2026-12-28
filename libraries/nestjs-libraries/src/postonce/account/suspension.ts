import { BRAND } from '../branding/branding';

/**
 * Suspending a workspace (D-194). The owner's command sets Organization.suspendedAt; from then on the
 * workspace can do nothing: nobody signs in to it, its API keys and app tokens stop, nothing is published,
 * no token is renewed. Posts that were waiting are held and never go out by themselves again.
 */
/**
 * What the person reads. It names the address of the privacy page, because a suspended person cannot reach
 * Settings: asking why, for a copy of their data or for its deletion goes by mail.
 */
export const SUSPENDED = `This account is suspended. Nothing is published from it. To ask why, or for a copy or the deletion of your data, write to ${BRAND.contactEmail}.`;

/** The note on a post that was waiting when its workspace was suspended. */
export const HELD_NOTE = 'held: the workspace was suspended. Schedule it again to send it.';

/** What the Failures screen says about a held post. */
export const HELD_REASON = 'This post was held because the workspace was suspended. Nothing was sent.';
export const HELD_HINT = 'Retry it to send it now, or give it a new time.';

type Membership = { suspendedAt?: Date | null; users: { role: string; disabled: boolean }[] };

/** The person who owns a suspended workspace is stopped everywhere, also in other workspaces they belong to. */
export const ownsSuspendedWorkspace = (workspaces: Membership[]): boolean =>
  workspaces.some((w) => !!w.suspendedAt && w.users[0]?.role === 'SUPERADMIN');

/**
 * The workspaces a person may use. A member who does not own the suspended workspace keeps the others;
 * the suspended one is gone from the list until it is restored.
 */
export const usableWorkspaces = <T extends Membership>(workspaces: T[]): T[] =>
  workspaces.filter((w) => !w.users[0]?.disabled && !w.suspendedAt);

/** True when someone is left with no workspace only because theirs is suspended: they are told so instead of being signed out silently. */
export const onlySuspendedLeft = (workspaces: Membership[]): boolean =>
  usableWorkspaces(workspaces).length === 0 && workspaces.some((w) => !!w.suspendedAt && !w.users[0]?.disabled);

export interface SuspendDeps {
  apply: boolean;
  undo: boolean;
  reason?: string;
  /** True for the owner's own workspace, which this command never suspends. */
  isOwners: boolean;
  /** Null when there is no such workspace. Names and counts only. */
  find: () => Promise<{ name: string; suspendedAt: Date | null; waitingTargets: number; waitingPosts: number; members: number } | null>;
  suspend: (reason: string) => Promise<{ heldTargets: number; heldPosts: number }>;
  restore: () => Promise<{ heldTargets: number; heldPosts: number }>;
  print: (line: string) => void;
}

/** The command: says what it would do, and does it only with --apply. */
export const suspendWorkspace = async (deps: SuspendDeps): Promise<void> => {
  const found = await deps.find();
  if (!found) {
    deps.print('No such workspace. Nothing was changed.');
    return;
  }
  deps.print(`Workspace: ${found.name}. Members: ${found.members}. Suspended: ${found.suspendedAt ? `yes, since ${found.suspendedAt.toISOString()}` : 'no'}.`);
  deps.print(`Waiting to be sent: ${found.waitingTargets} posts in Schedule, ${found.waitingPosts} posts in the calendar.`);
  if (deps.isOwners && !deps.undo) {
    deps.print('This is the owner\'s own workspace (POSTONCE_OWNER_WORKSPACE_ID). It is not suspended by this command. Nothing was changed.');
    return;
  }
  if (deps.undo && !found.suspendedAt) {
    deps.print('It is not suspended. Nothing was changed.');
    return;
  }
  if (!deps.undo && !deps.reason?.trim()) {
    deps.print('Give a reason with --reason "...". It is kept with the workspace and shown to nobody. Nothing was changed.');
    return;
  }
  if (!deps.apply) {
    deps.print(
      deps.undo
        ? 'Dry run: nothing was changed. Add --apply to restore it. Held posts stay held: the owner schedules them again.'
        : 'Dry run: nothing was changed. Add --apply to suspend it: sign-in, API keys, publishing and token renewal stop, waiting posts are held, and its running jobs (autopost, automations, repeating posts) are ended for good.',
    );
    return;
  }
  if (deps.undo) {
    const { heldTargets, heldPosts } = await deps.restore();
    deps.print(`Restored. Nothing goes out by itself: ${heldTargets + heldPosts} more posts were held first, and every held post waits for the owner to schedule it again.`);
    return;
  }
  const { heldTargets, heldPosts } = await deps.suspend(deps.reason!.trim());
  deps.print(`Suspended. Held: ${heldTargets} posts in Schedule, ${heldPosts} posts in the calendar. A post that was already being sent at this moment may still have gone out.`);
};
