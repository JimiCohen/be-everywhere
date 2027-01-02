import { HttpException, Injectable } from '@nestjs/common';
import type { OwnPost } from '../publishing/adapter';
import { sameText } from '../publishing/adapters/upstream.adapter';
import { WENT_OUT } from '../publishing/states';
import { ComposeRepository } from './compose.repository';
import { ComposeService } from './compose.service';
import { DraftService } from './draft.service';
import { ScheduleRepository } from './schedule.repository';
import { ScheduleService } from './schedule.service';

/** How many of our own sent posts are looked through. */
const SENT = 500;
/** The longest text a draft holds. */
const MAX_TEXT = 10_000;
/** Two texts look like one post when they share this many words, and this part of the shorter one: our choice. */
const SHARED_WORDS = 5;
const SHARED_PART = 0.6;

/** `unknown`: the platform does not list the account's posts to us, or did not answer now. */
export type WhereStatus = 'posted' | 'waiting' | 'looks_like' | 'looks_waiting' | 'missing' | 'unknown';

export interface ReuseInput {
  postId: string;
  integrationIds: string[];
  localTime: string;
  timeZone: string;
}

type Sent = Awaited<ReturnType<ScheduleRepository['sent']>>[number];

/** The words of a text, without links, signs and the shortest ones. */
const wordsOf = (text: string) => new Set((text.replace(/https?:\/\/\S+/g, ' ').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2));

interface Text {
  text: string;
  words: Set<string>;
}
const textOf = (text: string): Text => ({ text, words: wordsOf(text) });

/** How much two texts are one post: 0 is not at all, 2 the same text. */
function alike({ text, words: a }: Text, { text: other, words: b }: Text): number {
  if (text.trim() && sameText(text, other)) return 2;
  const shorter = Math.min(a.size, b.size);
  if (!shorter) return 0;
  const shared = [...a].filter((w) => b.has(w)).length;
  const enough = (shared >= SHARED_WORDS && shared / shorter >= SHARED_PART) || (shared === a.size && shared === b.size);
  return enough ? shared / Math.max(a.size, b.size) : 0;
}

const closest = <T extends Text>(post: Text, others: T[]) =>
  others.map((other) => ({ other, much: alike(post, other) })).filter((o) => o.much > 0).sort((a, b) => b.much - a.much)[0]?.other;

const fieldsOf = (row: Sent) => (row.variant.fields ?? {}) as { caption?: string; mediaIds?: string[] };

/** The posts of an account that did best, where each already went, and the same post for the other channels (D-228). Nothing is stored but the draft. */
@Injectable()
export class BestPostsService {
  constructor(
    private _schedule: ScheduleService,
    private _repository: ScheduleRepository,
    private _media: ComposeRepository,
    private _compose: ComposeService,
    private _drafts: DraftService,
  ) {}

  async list(organizationId: string, integrationId: string) {
    const { by, readAt, posts } = await this._schedule.bestPosts(organizationId, integrationId);
    const [channels, rows] = await Promise.all([this.others(organizationId, integrationId), this._repository.sent(organizationId, SENT)]);
    const sent = rows.map((row) => ({ row, ...textOf(fieldsOf(row).caption ?? '') }));
    const lists = await Promise.all(
      channels.map(async (c) => {
        // one account that does not answer must not hide the others, and a look at this page must not touch its login
        const listed: OwnPost[] | null = c.ownPosts ? await this._schedule.ownPosts(organizationId, c.id, false).catch(() => null) : null;
        return { id: c.id, listed: listed?.map(({ text, permalink }) => ({ permalink, ...textOf(text) })) ?? null, sent: sent.filter((s) => s.row.integrationId === c.id) };
      })
    );
    return {
      by,
      readAt,
      channels: channels.map(({ id, name, platformName }) => ({ id, name, platformName })),
      posts: posts.map((post) => {
        const text = textOf(post.text);
        const made = this.madeHere(rows, integrationId, post.id);
        return {
          ...post,
          where: lists.map((list): { integrationId: string; status: WhereStatus; permalink: string | null } => {
            const say = (status: WhereStatus, permalink: string | null = null) => ({ integrationId: list.id, status, permalink });
            const version = made && list.sent.find((s) => s.row.variant.composedPostId === made.variant.composedPostId);
            if (version) return say(WENT_OUT.includes(version.row.state) ? 'posted' : 'waiting', version.row.permalink);
            const there = closest(text, list.listed ?? []);
            if (there) return say('looks_like', there.permalink);
            const ours = closest(text, list.sent)?.row;
            if (ours) return say(WENT_OUT.includes(ours.state) ? 'looks_like' : 'looks_waiting', ours.permalink);
            return say(list.listed ? 'missing' : 'unknown');
          }),
        };
      }),
    };
  }

  async reuse(organizationId: string, userId: string, integrationId: string, input: ReuseInput) {
    // read again at the platform: the words come from there, not from the browser
    const { posts } = await this._schedule.bestPosts(organizationId, integrationId);
    const channels = (await this.others(organizationId, integrationId)).filter((c) => input.integrationIds.includes(c.id));
    if (channels.length !== new Set(input.integrationIds).size) throw new HttpException('One of the channels cannot take this post. Nothing was saved.', 400);
    const post = posts.find((p) => p.id === input.postId);
    if (!post) throw new HttpException('This post is no longer in the list. Nothing was saved.', 409);
    if (!post.text.trim()) throw new HttpException('This post has no words to start from. Nothing was saved.', 400);
    if (post.text.length > MAX_TEXT) throw new HttpException(`This post is longer than the ${MAX_TEXT} characters a draft holds. Nothing was saved.`, 400);

    const made = this.madeHere(await this._repository.sent(organizationId, SENT), integrationId, post.id);
    const wanted = (made && fieldsOf(made).mediaIds) ?? [];
    const there = await this._media.files(organizationId, wanted);
    const mediaIds = wanted.filter((id) => there.some((f) => f.id === id));

    const adapted = this._compose.status(organizationId).ai;
    const versions = adapted
      ? (await this._compose.adapt(organizationId, { masterCaption: post.text, mediaIds, channels: channels.map((c) => ({ integrationId: c.id, regenerate: true })) })).variants
      : [];
    // one that did not pass may say what the post does not (AR-8.3)
    const written = (id: string) => versions.find((v) => v.integrationId === id && v.status !== 'needs_attention')?.caption;
    const { id } = await this._drafts.create(organizationId, userId, {
      localTime: input.localTime,
      timeZone: input.timeZone,
      masterCaption: post.text,
      mediaIds,
      variants: channels.map((c) => ({ integrationId: c.id, caption: written(c.id) || post.text })),
    });
    return {
      id,
      adapted,
      notWritten: adapted ? channels.filter((c) => !written(c.id)).map((c) => `${c.platformName} · ${c.name}`) : [],
      filesLeft: mediaIds.length < wanted.length || (post.files && !mediaIds.length),
    };
  }

  private madeHere(rows: Sent[], integrationId: string, postId: string) {
    return rows.find((r) => r.integrationId === integrationId && r.externalId === postId);
  }

  /** The other channels of the workspace that can take a post now. */
  private async others(organizationId: string, integrationId: string) {
    return (await this._schedule.channels(organizationId)).filter((c) => c.id !== integrationId && c.canPublish && c.ready);
  }
}
