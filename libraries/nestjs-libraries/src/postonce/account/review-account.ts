import { newReviewId, REVIEW_DAYS, REVIEW_PLATFORMS } from './review-workspace';

export interface ReviewAccountDeps {
  address: string;
  apply: boolean;
  hasAccount: (address: string) => Promise<boolean>;
  /** The ID of a review workspace that is still there, or null. */
  other: () => Promise<string | null>;
  create: (account: { id: string; email: string }) => Promise<unknown>;
  print: (line: string) => void;
  now?: Date;
}

/** The command (D-208): says what it would do, and makes the account only with --apply. It opens nothing: the setting does. */
export const makeReviewAccount = async (deps: ReviewAccountDeps): Promise<void> => {
  const now = deps.now ?? new Date();
  const email = deps.address.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    deps.print('That is not an email address. Nothing was changed.');
    return;
  }
  if (await deps.hasAccount(email)) {
    deps.print('This address has an account already. Use one that has none. Nothing was changed.');
    return;
  }
  const other = await deps.other();
  if (other) {
    deps.print(`There is a review account already: ${other}. Erase it first. Nothing was changed.`);
    return;
  }
  if (!deps.apply) {
    deps.print('Would make one account with a workspace of its own, shut until its setting is in place.');
    deps.print('Dry run: nothing was changed. Add --apply to make it.');
    return;
  }
  const id = newReviewId(now);
  await deps.create({ id, email });
  const last = new Date(now.getTime() + REVIEW_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  deps.print(`Made. Workspace: ${id}. It is shut until the server has this setting; the date is its last day and can be earlier, not later:`);
  deps.print(`POSTONCE_REVIEW_WORKSPACE=${id};${REVIEW_PLATFORMS.join(',')};${last}`);
  deps.print('The web and the worker machine both need it: set it as a Fly secret, which reaches both. With only the web, the reviewer can write a post and nothing sends it.');
  deps.print('Nobody knows its password. Choose one with the link from postonce:reset-link.');
  deps.print('After the review, erase the account: it holds the tokens of the accounts the reviewer connected.');
};
