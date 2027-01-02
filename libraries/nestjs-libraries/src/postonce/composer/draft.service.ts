import { HttpException, Injectable } from '@nestjs/common';
import { getProfile } from '../profiles';
import { PostOnceAdapters } from '../publishing/scheduler.service';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
import { ComposeRepository } from './compose.repository';
import { readTable, type ImportRow } from './draft.import';
import { DraftRepository, type DraftInput } from './draft.repository';
import { ScheduleRepository } from './schedule.repository';
import { DRAFT_GONE, ScheduleService } from './schedule.service';

/** Drafts of one workspace at a time. */
const MAX_DRAFTS = 500;

/** Posts that are written and not scheduled (D-226): nothing here can be sent. Scheduling one goes through ScheduleService, like any new post. */
@Injectable()
export class DraftService {
  constructor(
    private _repository: DraftRepository,
    private _schedule: ScheduleService,
    private _channels: ScheduleRepository,
    private _media: ComposeRepository,
    private _adapters: PostOnceAdapters,
  ) {}

  async list(organizationId: string) {
    const rows = await this._repository.list(organizationId);
    const idsOf = (brief: unknown) => (brief as { mediaIds?: string[] } | null)?.mediaIds ?? [];
    const files = await this._media.files(organizationId, [...new Set(rows.flatMap((r) => idsOf(r.brief)))]);
    return rows.map((r) => {
      const media = idsOf(r.brief).flatMap((id) => files.filter((f) => f.id === id));
      return {
        id: r.id,
        masterCaption: r.masterCaption,
        localTime: r.localTime,
        timeZone: r.timeZone,
        savedAt: r.updatedAt,
        media,
        missingFiles: idsOf(r.brief).length - media.length,
        variants: r.variants.map((v) => {
          const fields = v.fields as { caption?: string; choices?: Record<string, unknown> | null };
          return {
            integrationId: v.integrationId,
            name: v.integration.name,
            platformName: this._adapters.displayName(v.integration.providerIdentifier),
            connected: !v.integration.deletedAt,
            caption: fields.caption ?? '',
            settings: fields.choices ?? null,
            locked: v.locked,
          };
        }),
      };
    });
  }

  async create(organizationId: string, userId: string, draft: DraftInput) {
    await this.own(organizationId, draft);
    await this.room(organizationId, 1);
    const [id] = await this._repository.create(organizationId, userId, [draft]);
    return { id };
  }

  async update(organizationId: string, id: string, draft: DraftInput, seen?: Date) {
    await this.own(organizationId, draft);
    if (!(await this._repository.update(organizationId, id, draft, seen))) throw new HttpException(DRAFT_GONE, 409);
    return { id };
  }

  async remove(organizationId: string, id: string) {
    if (!(await this._repository.remove(organizationId, id))) throw new HttpException(DRAFT_GONE, 409);
    return { ok: true };
  }

  /** Every row of the table with what is wrong with it. Saves nothing. */
  async checkTable(organizationId: string, csv: string, timeZone: string) {
    const { problems, rows } = await this.read(organizationId, csv, timeZone);
    return { problems, rows: rows.map(({ post, ...row }) => row) };
  }

  /** Saves the rows the person saw as good as drafts. They are read and checked again; when one of them is no longer good, nothing is saved. */
  async saveTable(organizationId: string, userId: string, csv: string, timeZone: string, chosen: number[]) {
    const { problems, rows } = await this.read(organizationId, csv, timeZone);
    const good = rows.filter((r) => chosen.includes(r.row) && r.post);
    if (!good.length || good.length !== new Set(chosen).size) {
      throw new HttpException({ message: 'Nothing was saved. Look at the rows again.', problems, rows: rows.map(({ post, ...row }) => row) }, 422);
    }
    await this.room(organizationId, good.length);
    await this._repository.create(
      organizationId,
      userId,
      good.map(({ post, caption }) => ({
        localTime: post!.localTime,
        timeZone,
        masterCaption: caption,
        mediaIds: [],
        variants: post!.integrationIds.map((integrationId) => ({ integrationId, caption })),
      }))
    );
    return { saved: good.length };
  }

  private async read(organizationId: string, csv: string, timeZone: string) {
    const channels = (await this._channels.channels(organizationId)).map((c) => ({
      id: c.id,
      name: c.name,
      platformName: this._adapters.displayName(c.platform),
      // a platform without a profile is refused by the checks, in their words
      textAlone: !!(getProfile(c.platform)?.formats.text ?? !getProfile(c.platform)),
    }));
    const { problems, rows } = readTable(csv, channels);
    const readable = rows.filter((r) => r.post);
    const plans = await this._schedule.checkTexts(
      organizationId,
      readable.map(({ post, caption }) => ({
        localTime: post!.localTime,
        timeZone,
        variants: post!.integrationIds.map((integrationId) => ({ integrationId, caption, confirmations: [] })),
      }))
    );
    return {
      problems,
      rows: rows.map((r): ImportRow => {
        const plan = plans[readable.indexOf(r)];
        if (!plan) return r;
        const say = (blocks: boolean) =>
          plan.variants.flatMap((v) => v.issues.filter((i) => (i.severity === 'block') === blocks).map((i) => `${plan.variants.length > 1 ? `${v.channelName}: ` : ''}${i.message}`));
        const errors = [...plan.problems, ...say(true)];
        return { ...r, errors, notes: say(false), post: errors.length ? null : r.post };
      }),
    };
  }

  /** Only the workspace's own channels (AR-0.1). */
  private async own(organizationId: string, draft: DraftInput) {
    const ids = new Set(draft.variants.map((v) => v.integrationId));
    if (ids.size !== draft.variants.length || (await this._channels.channels(organizationId, [...ids])).length !== ids.size) {
      throw new HttpException('One of the channels is not one of your channels. The draft was not saved.', 400);
    }
  }

  private async room(organizationId: string, more: number) {
    const have = await this._repository.count(organizationId);
    if (have + more > MAX_DRAFTS) throw new HttpException(`${BRAND.name} keeps up to ${MAX_DRAFTS} drafts, and you have ${have}. Nothing was saved.`, 400);
  }
}
