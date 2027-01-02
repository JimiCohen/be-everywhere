import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { tmpdir } from 'os';
import { extname, join, resolve, sep } from 'path';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { LocalStorage } from '@gitroom/nestjs-libraries/upload/local.storage';
import { getMaxSize, maxSizeStream } from '@gitroom/nestjs-libraries/upload/custom.upload.validation';
import { STORAGE_FULL } from '../account/workspace-limits';
import { WorkspaceLimitsService } from '../account/workspace-limits.service';
import { StoredFilesService } from '../storage/stored-files.service';
import { getProfile } from '../profiles';
import { strategyFor } from '../profiles/strategy';
import type { Change, Issue } from '../validators/types';
import { Box, CaptionCue } from './captions';
import { Probe, probeMedia } from './ffmpeg';
import { documentFromPictures, quoteCard } from './cards';
import { checkOpening, extractCover } from './opening';
import type { ReframeSuggestion } from './reframe';
import { DurationPart, EXTENSION } from './plan';
import { renderRendition, RenditionResult } from './render';
import { RenditionClaim, RenditionRepository } from './rendition.repository';

export interface RenditionTarget {
  platform: string;
  format: string;
  /** approved cut window, or one part of an approved split (AR-4.6) */
  edit?: DurationPart;
  /** 1..n for split parts; 0 (default) for a whole rendition */
  part?: number;
  captions?: CaptionCue[];
  /** carousel items after the first: slide 1's ratio (AR-4.4) */
  aspect?: number;
  /** owner-picked cover time, in seconds of the rendition */
  coverAtSec?: number;
  /** an owner-approved crop, in the source's displayed pixels (ALL-14) */
  crop?: Box;
  /** owner overrides for DEFAULT and SOFT rules, e.g. { 'ALL-11': false } */
  overrides?: Record<string, boolean>;
  /** rebuild even if a finished rendition exists */
  replace?: boolean;
}

/** What shapes the file beyond the source and the profile; a finished rendition is reused only for the same request. */
const requestKeyOf = (t: RenditionTarget) =>
  createHash('sha1')
    .update(JSON.stringify([t.edit ?? null, t.captions ?? null, t.aspect ?? null, t.coverAtSec ?? null, t.overrides ?? null, t.crop ?? null]))
    .digest('hex');

/** How often a running build writes its progress (and renews its lease). */
export const PROGRESS_WRITE_MS = 2000;

/** A media file that cannot be read for a build however often it is tried; jobs do not retry it. */
export class MediaUnavailableError extends Error {
  override readonly name = 'MediaUnavailableError';
}

export type BuildResult = RenditionResult & { publicUrl?: string; coverPublicUrl?: string; reused?: boolean };

/**
 * Builds and stores the renditions of one media file: probe once, render each target, check it,
 * store it through the configured storage provider (local or R2, from UploadFactory) and record it.
 * The original is only read. One target failing never stops the others. `media.path` is a local file.
 */
@Injectable()
export class RenditionService {
  private _storage = UploadFactory.createStorage();

  constructor(
    private _repo: RenditionRepository,
    private _limits: WorkspaceLimitsService,
    private _files: StoredFilesService,
  ) {}

  async build(organizationId: string, media: { id: string; path: string }, targets: RenditionTarget[], onProgress?: (fraction: number) => void) {
    const work = mkdtempSync(join(tmpdir(), 'postonce-rendition-'));
    const results: BuildResult[] = [];
    let probe: Probe | undefined;
    try {
      for (const [i, t] of targets.entries()) {
        const profile = getProfile(t.platform);
        let claim: RenditionClaim | undefined;
        let reporter: ReturnType<RenditionService['progressWriter']> | undefined;
        const requestKey = requestKeyOf(t);
        const stored: string[] = [];
        try {
          if (!profile) throw new Error(`No profile for ${t.platform}.`);
          const quota = await this._limits.roomForVersions(organizationId);
          const started = await this._repo.start(
            organizationId,
            { mediaId: media.id, platform: t.platform, format: t.format, profileVersion: profile.profileVersion, part: t.part ?? 0 },
            { requestKey, edit: t.edit, burnedCaptions: !!t.captions?.length },
            { replace: t.replace, once: !!quota },
          );
          if ('existing' in started) {
            const e = started.existing;
            results.push({ status: 'ready', reused: true, publicUrl: e.publicUrl ?? undefined, coverPublicUrl: e.coverPublicUrl ?? undefined, changes: (e.changes as unknown as Change[]) ?? [], issues: (e.issues as unknown as Issue[]) ?? [], ...(e.reframe ? { reframe: e.reframe as unknown as ReframeSuggestion } : {}) });
            continue;
          }
          claim = started;
          // D-208: asked again with this version counted; what is refused is shown on its row
          const room = quota && (await this._limits.roomForVersions(organizationId));
          if (room && (room.versions < 0 || room.bytes <= 0)) throw new Error(STORAGE_FULL);
          probe ??= await probeMedia(media.path);
          const strategy = strategyFor(t.platform);
          reporter = this.progressWriter(organizationId, claim, (f) => onProgress?.((i + f) / targets.length));
          const r = await renderRendition({ sourcePath: media.path, probe, platform: t.platform, format: t.format, outDir: work, edit: t.edit, captions: t.captions, aspect: t.aspect, crop: t.crop, onProgress: reporter.report });
          // no progress write may land after (and invalidate the claim of) the final write
          await reporter.settle();
          const message = r.issues.map((x) => x.message).join(' ');
          if (r.status === 'needs_attention') {
            await this._repo.waitForOwner(organizationId, claim, { error: message, issues: r.issues, proposal: r.proposal });
            results.push(r);
            continue;
          }
          if (r.status === 'failed') {
            await this._repo.fail(organizationId, claim, { error: message, issues: r.issues });
            results.push(r);
            continue;
          }

          // opening checks and the cover run on the rendition itself, with this platform's rules
          const video = r.probe!.info.kind === 'video';
          const issues = [...r.issues, ...(video ? (await checkOpening(r.path!, r.probe!, strategy, t.overrides)).issues : [])];
          // D-213: everything that can fail comes before the first file is stored
          const c = video ? await extractCover(r.path!, join(work, `cover-${i}.jpg`), t.coverAtSec, strategy) : undefined;
          const made = { ...r.probe!, ...(c ? { coverBytes: statSync(c.path).size } : {}) };
          if (room) {
            // its size is on its row before the space is asked again, so of two builds at once both see both
            await this._repo.reserve(organizationId, claim, made);
            const left = await this._limits.roomForVersions(organizationId);
            if (left && left.bytes < 0) throw new Error(STORAGE_FULL);
          }
          const publicUrl = await this.store(r.path!, r.probe!.info.mime);
          stored.push(publicUrl);
          let cover: { atSec: number; url: string } | undefined;
          if (c) {
            cover = { atSec: c.atSec, url: await this.store(c.path, 'image/jpeg') };
            stored.push(cover.url);
          }
          await this._repo.complete(organizationId, claim, {
            requestKey,
            path: publicUrl,
            publicUrl,
            probe: made,
            changes: r.changes,
            issues,
            coverFrameSec: cover?.atSec,
            coverPublicUrl: cover?.url,
            reframe: r.reframe,
          });
          results.push({ ...r, issues, publicUrl, coverPublicUrl: cover?.url });
        } catch (e) {
          const error = (e as Error).message;
          results.push({ status: 'failed', changes: [], issues: [{ ruleId: 'AR-4.2', severity: 'block', message: error }] });
          await reporter?.settle();
          if (claim) await this._repo.fail(organizationId, claim, { error }).catch(() => undefined);
          // only what no row names: a finished row whose answer was lost keeps its files
          await this._files.removeUnused(stored);
        } finally {
          onProgress?.((i + 1) / targets.length);
        }
      }
    } finally {
      if (existsSync(work)) rmSync(work, { recursive: true, force: true });
    }
    return results;
  }

  /**
   * A quote card for a text-only post (ALL-13): made, checked, stored and added to the media library,
   * so it then gets renditions like any picture. Returns the new media, or why no card was made.
   */
  async quoteCardToMedia(organizationId: string, text: string, platform: string, format: string) {
    const dir = mkdtempSync(join(tmpdir(), 'postonce-card-'));
    const stored: string[] = [];
    try {
      const r = await quoteCard(text, platform, format, dir);
      if (r.status !== 'ready') return { ...r, media: undefined };
      const publicUrl = await this.store(r.path!, r.probe!.info.mime);
      stored.push(publicUrl);
      const media = await this._repo.saveMedia(organizationId, publicUrl.split('/').pop()!, publicUrl);
      return { ...r, path: undefined, publicUrl, media };
    } catch (e) {
      await this._files.removeUnused(stored);
      throw e;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * A PDF document carousel from several pictures of the media library, in page order (AR-4.11,
   * LI-12). Recorded as a rendition of the first picture, with every source ID kept in `sources`.
   */
  async buildDocument(organizationId: string, mediaIds: string[], platform: string, format: string, opts: { replace?: boolean } = {}): Promise<BuildResult> {
    const profile = getProfile(platform);
    if (!profile) return { status: 'needs_attention', changes: [], issues: [{ ruleId: 'AR-4.9', severity: 'block', message: `No profile for ${platform}.` }] };
    if (!mediaIds.length) return { status: 'needs_attention', changes: [], issues: [{ ruleId: 'AR-4.11', severity: 'block', message: 'A document needs at least one picture.' }] };
    const requestKey = createHash('sha1').update(JSON.stringify(['document', mediaIds])).digest('hex');
    const dir = mkdtempSync(join(tmpdir(), 'postonce-document-'));
    const stored: string[] = [];
    let claim: RenditionClaim | undefined;
    try {
      const started = await this._repo.start(organizationId, { mediaId: mediaIds[0], platform, format, profileVersion: profile.profileVersion, part: 0, variant: `document:${requestKey}` }, { requestKey }, opts);
      if ('existing' in started) {
        const e = started.existing;
        return { status: 'ready', reused: true, publicUrl: e.publicUrl ?? undefined, changes: (e.changes as unknown as Change[]) ?? [], issues: (e.issues as unknown as Issue[]) ?? [] };
      }
      claim = started;
      const paths: string[] = [];
      for (const [i, id] of mediaIds.entries()) {
        const media = await this._repo.mediaForBuild(organizationId, id);
        if (!media) throw new MediaUnavailableError(`Page ${i + 1}: media not found in this organization.`);
        const sub = join(dir, String(i));
        mkdirSync(sub);
        paths.push(await this.localCopy(media, sub));
      }
      const r = await documentFromPictures(paths, platform, format, dir);
      const message = r.issues.map((x) => x.message).join(' ');
      if (r.status === 'needs_attention') {
        await this._repo.waitForOwner(organizationId, claim, { error: message, issues: r.issues });
        return r;
      }
      if (r.status === 'failed') {
        await this._repo.fail(organizationId, claim, { error: message, issues: r.issues });
        return r;
      }
      const publicUrl = await this.store(r.path!, 'application/pdf', 'pdf');
      stored.push(publicUrl);
      await this._repo.complete(organizationId, claim, {
        requestKey,
        path: publicUrl,
        publicUrl,
        probe: { pages: r.pages, bytes: r.bytes, mime: 'application/pdf' },
        changes: r.changes,
        issues: r.issues,
        sources: mediaIds,
      });
      return { status: 'ready', publicUrl, changes: r.changes, issues: r.issues };
    } catch (e) {
      const error = (e as Error).message;
      if (claim) await this._repo.fail(organizationId, claim, { error }).catch(() => undefined);
      await this._files.removeUnused(stored);
      return { status: 'failed', changes: [], issues: [{ ruleId: 'AR-4.11', severity: 'block', message: error }] };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Builds renditions of a media library file by ID: the file is copied from storage to a temporary
   * folder (only the ID travels through the job, AR-4.7), built, and the copy removed.
   */
  async buildFromMedia(organizationId: string, mediaId: string, targets: RenditionTarget[], onProgress?: (fraction: number) => void) {
    const media = await this._repo.mediaForBuild(organizationId, mediaId);
    if (!media) throw new MediaUnavailableError('Media not found in this organization.');
    const dir = mkdtempSync(join(tmpdir(), 'postonce-source-'));
    try {
      const path = await this.localCopy(media, dir);
      return await this.build(organizationId, { id: media.id, path }, targets, onProgress);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * A local path for a stored media file. Only files of this app's own storage are read: local
   * uploads straight from the upload folder, cloud files through a signed download URL. Any other
   * URL is refused, so a media row can never make the worker fetch an arbitrary address.
   */
  private async localCopy(media: { name: string; path: string }, dir: string) {
    if (!this._storage.isStoredUrl(media.path)) throw new MediaUnavailableError('This file is not in this account\'s storage, so it cannot be converted.');
    if (this._storage instanceof LocalStorage) {
      if (!process.env.UPLOAD_DIRECTORY) throw new MediaUnavailableError('UPLOAD_DIRECTORY is not set, so local uploads cannot be read.');
      const base = realpathSync(resolve(process.env.UPLOAD_DIRECTORY));
      const local = resolve(base + media.path.slice((process.env.FRONTEND_URL + '/uploads').length));
      // realpath too, so a link inside the upload folder cannot point outside it
      if (!local.startsWith(base + sep) || !existsSync(local) || !realpathSync(local).startsWith(base + sep))
        throw new MediaUnavailableError('The stored file could not be found.');
      return local;
    }
    if (!this._storage.signDownloadUrl) throw new MediaUnavailableError('This storage cannot hand files to the converter.');
    // the key is the last part of the stored URL, as the storage's own removeFile reads it
    const res = await fetch(await this._storage.signDownloadUrl(media.path.split('/').pop()!));
    if (!res.ok || !res.body) throw new Error(`Could not download the stored file (HTTP ${res.status}).`);
    const out = join(dir, `source${extname(media.name).toLowerCase() || '.bin'}`);
    // the upload size cap applies here too, so a wrong row cannot fill the disk
    await pipeline(Readable.fromWeb(res.body as never), maxSizeStream(getMaxSize('video/mp4')), createWriteStream(out));
    return out;
  }

  /**
   * Passes transcode progress on and writes it to the rendition row, at most every PROGRESS_WRITE_MS,
   * one write at a time. Each write renews the build's lease. A failed progress write is not fatal:
   * the final write decides.
   */
  private progressWriter(organizationId: string, claim: RenditionClaim, onFraction: (f: number) => void) {
    let last = 0;
    let closed = false;
    let chain: Promise<unknown> = Promise.resolve();
    return {
      report: (f: number) => {
        onFraction(f);
        if (closed || Date.now() - last < PROGRESS_WRITE_MS) return;
        last = Date.now();
        chain = chain.then(() => this._repo.progress(organizationId, claim, f * 100)).catch(() => undefined);
      },
      settle: () => {
        closed = true;
        return chain;
      },
    };
  }

  /** Streams a checked file into storage and returns its public URL. */
  private async store(path: string, mime: string, ext = EXTENSION[mime]) {
    if (!ext) throw new Error(`Cannot store ${mime}.`);
    return (await this._storage.uploadStream(createReadStream(path), mime, ext)).path;
  }
}
