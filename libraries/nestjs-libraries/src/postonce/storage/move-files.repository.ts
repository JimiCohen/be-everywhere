import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { TERMINAL_STATES } from '../publishing/states';
import type { AddressRow } from './move-files';

const NAMES_A_FILE = { contains: '/uploads/' };
const any = (...columns: string[]) => ({ OR: columns.map((column) => ({ [column]: NAMES_A_FILE })) });

/** Every text column in which a stored file is named, deleted rows included, for the move to the bucket (D-212). */
@Injectable()
export class MoveFilesRepository {
  constructor(
    private _media: PrismaRepository<'media'>,
    private _rendition: PrismaRepository<'rendition'>,
    private _clipping: PrismaRepository<'clipping'>,
    private _clip: PrismaRepository<'clippingClip'>,
    private _integration: PrismaRepository<'integration'>,
    private _post: PrismaRepository<'post'>,
    private _sets: PrismaRepository<'sets'>,
    private _signatures: PrismaRepository<'signatures'>,
  ) {}

  async rows(): Promise<AddressRow[]> {
    const [media, renditions, clippings, clips, channels, posts, sets, signatures] = await Promise.all([
      this._media.model.media.findMany({ where: any('path', 'thumbnail'), select: { id: true, path: true, thumbnail: true } }),
      this._rendition.model.rendition.findMany({ where: any('path', 'publicUrl', 'coverPublicUrl'), select: { id: true, path: true, publicUrl: true, coverPublicUrl: true } }),
      this._clipping.model.clipping.findMany({ where: any('thumbnail'), select: { id: true, thumbnail: true } }),
      this._clip.model.clippingClip.findMany({ where: any('path', 'thumbnail'), select: { id: true, path: true, thumbnail: true } }),
      this._integration.model.integration.findMany({ where: any('picture'), select: { id: true, picture: true } }),
      this._post.model.post.findMany({ where: any('image', 'settings', 'content'), select: { id: true, image: true, settings: true, content: true } }),
      this._sets.model.sets.findMany({ where: any('content'), select: { id: true, content: true } }),
      this._signatures.model.signatures.findMany({ where: any('content'), select: { id: true, content: true } }),
    ]);
    const open = new Set(
      (await this._post.model.post.findMany({ where: { id: { in: posts.map(({ id }) => id) }, poTargets: { some: { state: { notIn: [...TERMINAL_STATES] } } } }, select: { id: true } })).map(({ id }) => id),
    );
    const places = (table: string, rows: ({ id: string } & Record<string, string | null>)[], waits = (_id: string) => false) =>
      rows.flatMap(({ id, ...columns }) => Object.entries(columns).flatMap(([column, text]) => (text?.includes('/uploads/') ? [{ table, id, column, text, waits: waits(id) }] : [])));
    return [
      ...places('media', media),
      ...places('rendition', renditions),
      ...places('clipping', clippings),
      ...places('clippingClip', clips),
      ...places('integration', channels),
      ...places('post', posts, (id) => open.has(id)),
      ...places('sets', sets),
      ...places('signatures', signatures),
    ];
  }

  /** False when the row no longer says what was read, or when the post got a target that is not finished meanwhile. */
  async replace({ table, id, column, text }: AddressRow, next: string): Promise<boolean> {
    const change = { where: { id, [column]: text }, data: { [column]: next } };
    const { count } = await {
      media: () => this._media.model.media.updateMany(change),
      rendition: () => this._rendition.model.rendition.updateMany(change),
      clipping: () => this._clipping.model.clipping.updateMany(change),
      clippingClip: () => this._clip.model.clippingClip.updateMany(change),
      integration: () => this._integration.model.integration.updateMany(change),
      post: () => this._post.model.post.updateMany({ ...change, where: { ...change.where, poTargets: { every: { state: { in: [...TERMINAL_STATES] } } } } }),
      sets: () => this._sets.model.sets.updateMany(change),
      signatures: () => this._signatures.model.signatures.updateMany(change),
    }[table as 'media']();
    return count > 0;
  }
}
