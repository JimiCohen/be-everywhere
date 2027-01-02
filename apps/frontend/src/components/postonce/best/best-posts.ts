/** View model of the Best posts page (D-228). Plain words; no em dashes. */
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export interface WherePosted {
  integrationId: string;
  status: 'posted' | 'waiting' | 'looks_like' | 'looks_waiting' | 'missing' | 'unknown';
  permalink: string | null;
}

export interface BestPost {
  id: string;
  text: string;
  picture: string | null;
  at: string | null;
  permalink: string | null;
  files: boolean;
  numbers: { name: string; count: number }[];
  rank: number | null;
  /** the platform did not answer for this one */
  unread?: boolean;
  where: WherePosted[];
}

export interface BestPostList {
  by: string;
  readAt: string;
  channels: { id: string; name: string; platformName: string }[];
  posts: BestPost[];
}

export interface ReuseResult {
  adapted: boolean;
  notWritten: string[];
  filesLeft: boolean;
}

/** The channels where nobody knows of this post: chosen from the start, so that one click is enough. */
export const notThereYet = (post: BestPost) => post.where.filter((w) => w.status === 'missing' || w.status === 'unknown').map((w) => w.integrationId);

export function whereWords(status: WherePosted['status'], platformName: string): string {
  if (status === 'posted') return 'Posted there';
  if (status === 'waiting') return 'Waiting to go out there';
  if (status === 'looks_like') return 'Looks like it is there already';
  if (status === 'looks_waiting') return 'A post much like it waits to go out there';
  if (status === 'missing') return `Not among the latest posts ${platformName} shows us`;
  return `${BRAND.name} cannot see whether it is there`;
}

/** What the person has to know about the draft that was just saved. */
export function savedWords(result: ReuseResult, channels: number): string[] {
  return [
    `Saved as a draft for ${channels === 1 ? 'one channel' : `${channels} channels`}. Nothing is scheduled.`,
    ...(result.adapted ? [] : ['Every channel has the same words for now. Change them for each one before you schedule.']),
    ...(result.notWritten.length ? [`No version passed our checks for ${result.notWritten.join(', ')}. The original words are there instead.`] : []),
    'A poll, a quoted post or a link that only stood on a card may be missing. Compare the draft with the original.',
    ...(result.filesLeft ? ['Its pictures or video are not all in the draft. Add them there.'] : []),
  ];
}
