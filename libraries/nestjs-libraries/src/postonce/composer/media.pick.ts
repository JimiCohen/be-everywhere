import type { FormatId, PlatformProfile } from '../profiles/profile.schema';
import type { MediaInfo } from '../validators/types';
import type { ComposeRepository } from './compose.repository';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export type MediaRow = Awaited<ReturnType<ComposeRepository['media']>>[number];
export type MediaPreview = { mediaId: string; kind: MediaInfo['kind']; url: string };
export type MediaPick = { format: FormatId; info: MediaInfo[]; preview: MediaPreview[] } | { format: string; problem: string };

export const FILES_OFF = 'Pictures and video cannot be sent from Schedule yet.';

/**
 * D-210: the versions are made by the worker. With local storage on Fly the files are on the web machine's
 * disk, which the worker cannot read, so no version can be made. One machine for both, or a bucket, is fine.
 */
export const filesOff = (env: Record<string, string | undefined>): string | null =>
  (env.STORAGE_PROVIDER || 'local') === 'local' && env.FLY_PROCESS_GROUP ? FILES_OFF : null;

/** Used by the browser too, so this file imports nothing from the server. What a post with this media is on a platform: `has` says which formats it takes there. */
export function formatFor(kind: MediaInfo['kind'], count: number, has: (format: FormatId) => boolean): FormatId {
  if (kind === 'video') return !has('video') && has('reel') ? 'reel' : 'video';
  return count > 1 && has('carousel') ? 'carousel' : 'image';
}

/** The format and the platform's own version of each file, for compose and for Schedule: from finished renditions only, by ID (AR-4.7). */
export function pickMedia(
  media: MediaRow[],
  platform: string,
  { displayName: name, formats }: Pick<PlatformProfile, 'displayName' | 'formats'>,
  /** the formats with media its publisher takes */
  takes: readonly FormatId[] = [],
): MediaPick {
  if (!media.length) {
    if (!formats.text) return { format: 'text', problem: `${name} does not take text alone. Add ${takes.includes('image') ? 'a picture or a video' : 'a video'} to your post.` };
    return { format: 'text', info: [], preview: [] };
  }
  const kinds = new Set(media.map((m) => (m.type === 'video' ? 'video' : 'image')));
  if (kinds.size > 1) return { format: 'text', problem: 'Use pictures or one video, not both, in one post.' };
  const format = formatFor(kinds.has('video') ? 'video' : 'image', media.length, (f) => !!formats[f] && takes.includes(f));
  if (!formats[format]) {
    const problem = formats.text
      ? `${name} takes text only here. Remove the media or leave ${name} out of this post.`
      : `${BRAND.name} cannot post ${format === 'video' ? 'a video' : 'pictures'} to ${name}. Use other media or leave ${name} out of this post.`;
    return { format, problem };
  }
  const info: MediaInfo[] = [];
  const preview: MediaPreview[] = [];
  for (const m of media) {
    const r = m.renditions.find((x) => x.platform === platform && x.format === format && x.status === 'completed');
    const probe = r?.probe as { info?: MediaInfo } | null | undefined;
    if (!r?.publicUrl || !probe?.info) return { format, problem: `Make the ${name} version of your media first, then try again.` };
    info.push({ ...probe.info, ...(m.alt ? { altText: m.alt } : {}) });
    preview.push({ mediaId: m.id, kind: probe.info.kind, url: r.publicUrl });
  }
  return { format, info, preview };
}
