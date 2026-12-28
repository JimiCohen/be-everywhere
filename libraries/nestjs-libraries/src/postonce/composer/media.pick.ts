import type { FormatId, PlatformProfile } from '../profiles/profile.schema';
import type { MediaInfo } from '../validators/types';
import type { ComposeRepository } from './compose.repository';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export type MediaRow = Awaited<ReturnType<ComposeRepository['media']>>[number];
export type MediaPreview = { mediaId: string; kind: MediaInfo['kind']; url: string };
export type MediaPick = { format: FormatId; info: MediaInfo[]; preview: MediaPreview[] } | { format: string; problem: string };

/** The format and the platform's own version of each file, for compose and for Schedule: from finished renditions only, by ID (AR-4.7). */
export function pickMedia(media: MediaRow[], platform: string, { displayName: name, formats }: Pick<PlatformProfile, 'displayName' | 'formats'>): MediaPick {
  if (!media.length) {
    if (!formats.text) return { format: 'text', problem: `${name} does not take text alone. Add a video to your post.` };
    return { format: 'text', info: [], preview: [] };
  }
  const kinds = new Set(media.map((m) => (m.type === 'video' ? 'video' : 'image')));
  if (kinds.size > 1) return { format: 'text', problem: 'Use pictures or one video, not both, in one post.' };
  const format: FormatId = kinds.has('video') ? 'video' : 'image';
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
