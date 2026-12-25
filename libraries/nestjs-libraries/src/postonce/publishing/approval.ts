import { createHash } from 'crypto';

/**
 * AR-5.3: pressing Schedule is the approval, and it is bound to a hash of
 * exactly what will be sent: the text, the media (by file and alt text, in
 * order) and the platform settings. The same function hashes the content when
 * the owner approves and again from the stored post right before the platform
 * call, so any later edit makes the hashes differ and the publish is refused.
 */

export interface ApprovedContent {
  text: string;
  /**
   * `ref` is the media library ID when the item has one, else its path: upstream may swap
   * the file of a library item for a normalised copy, which is not an edit by the owner.
   */
  media: { ref: string; alt?: string | null }[];
  /** provider settings as stored on the post */
  settings: Record<string, unknown>;
}

/** JSON with object keys sorted at every level, so the same content always gives the same string */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function approvalHash(c: ApprovedContent): string {
  const body = stable({
    v: 1,
    text: c.text,
    media: c.media.map((m) => ({ ref: m.ref, alt: m.alt ?? '' })),
    settings: c.settings,
  });
  return createHash('sha256').update(body).digest('hex');
}

/** One media item as upstream stores it in `Post.image` (JSON). */
export interface StoredMedia {
  id?: string;
  path?: string;
  alt?: string | null;
}

/** The approved-content view of an upstream post row: what the approval hash covers. */
export function approvedContentOf(post: { content: string; image: string | null; settings: string | null }): ApprovedContent {
  const parse = <T>(raw: string | null, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      // an unreadable value still hashes, as itself, so any edit to it is noticed
      return raw as unknown as T;
    }
  };
  const media = parse<StoredMedia[] | string>(post.image, []);
  const settings = parse<Record<string, unknown> | string>(post.settings, {});
  return {
    text: post.content,
    media: Array.isArray(media) ? media.map((m) => ({ ref: m.id || m.path || '', alt: m.alt ?? null })) : [{ ref: String(media) }],
    settings: typeof settings === 'object' && settings !== null ? settings : { raw: settings },
  };
}
