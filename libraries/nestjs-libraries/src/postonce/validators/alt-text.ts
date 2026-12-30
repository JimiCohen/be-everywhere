import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { getProfile } from '../profiles';

/** For the Calendar composer (D-205): Schedule checks the same limits itself, in `validateVariant`. */
const limitOf = (platform: string) => getProfile(platform)?.formats.image?.images?.altTextMaxLength?.value;

/** What to tell the person who saves a post with a picture description the platform does not take, or null. */
export function altTextProblem(platform: string, media: { path: string; alt?: string }[]): string | null {
  const limit = limitOf(platform);
  const long = limit && media.find((m) => (m.alt?.trim().length ?? 0) > limit && !hasExtension(m.path, 'mp4'));
  return long ? `The description of a picture has ${long.alt!.trim().length} characters; ${getProfile(platform)!.displayName} allows ${limit}. Shorten it.` : null;
}

/** The description as it is sent. Only a post saved before `altTextProblem` was asked can be too long: it is cut between two words, so that the post still goes out. */
export function altTextToSend(platform: string, alt: string): string {
  const limit = limitOf(platform);
  if (!limit || alt.length <= limit) return alt;
  const cut = alt.slice(0, limit + 1);
  const space = cut.search(/\s\S*$/);
  return space > 0 ? cut.slice(0, space).trimEnd() : alt.slice(0, limit);
}
