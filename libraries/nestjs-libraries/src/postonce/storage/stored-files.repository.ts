import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

/** The files a post row names. A picture converted for one platform is in no other row. */
const postFiles = (image: string | null): string[] => {
  try {
    const list = JSON.parse(image || '[]');
    return (Array.isArray(list) ? list : []).flatMap((file) => [file?.path, file?.url, file?.thumbnail]);
  } catch {
    return [];
  }
};

/** Every table that names a stored file, deleted rows included (D-168, D-176). */
@Injectable()
export class StoredFilesRepository {
  constructor(
    private _media: PrismaRepository<'media'>,
    private _rendition: PrismaRepository<'rendition'>,
    private _clip: PrismaRepository<'clippingClip'>,
    private _integration: PrismaRepository<'integration'>,
    private _post: PrismaRepository<'post'>,
  ) {}

  /** The files these workspaces name; with `among`, only the rows that name one of those. */
  async named(where: { organizationId?: string | { not: string } }, among?: string[]) {
    const some = among && { in: among };
    const [media, renditions, clips, channels, posts] = await Promise.all([
      this._media.model.media.findMany({ where: { ...where, ...(some && { OR: [{ path: some }, { thumbnail: some }] }) }, select: { path: true, thumbnail: true } }),
      this._rendition.model.rendition.findMany({ where: { ...where, ...(some && { OR: [{ publicUrl: some }, { coverPublicUrl: some }] }) }, select: { publicUrl: true, coverPublicUrl: true } }),
      this._clip.model.clippingClip.findMany({ where: { clipping: where, ...(some && { OR: [{ path: some }, { thumbnail: some }] }) }, select: { path: true, thumbnail: true } }),
      this._integration.model.integration.findMany({ where: { ...where, ...(some && { picture: some }) }, select: { picture: true } }),
      this._post.model.post.findMany({ where: { ...where, ...(among && { OR: among.map((path) => ({ image: { contains: path } })) }) }, select: { image: true } }),
    ]);
    return [...[...media, ...renditions, ...clips, ...channels].flatMap((row) => Object.values(row)), ...posts.flatMap(({ image }) => postFiles(image))].filter(
      (path): path is string => typeof path === 'string' && !!path,
    );
  }
}
