import { createHash } from 'crypto';
import { existsSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { basename, extname, join } from 'path';
import sharp from 'sharp';
import { getProfile } from '../profiles';
import type { FormatId, PlatformProfile } from '../profiles/profile.schema';
import { rulePrefix, strategyFor } from '../profiles/strategy';
import type { Change, Issue, MediaInfo } from '../validators/types';
import { validateVariant } from '../validators/validate';
import { Box, CaptionCue, captionOverlays, Overlay, SafeZone } from './captions';
import { assertLocalPath, ffmpeg, Probe, probeMedia } from './ffmpeg';
import { cropProblem, ReframeSuggestion, reframeRatio, suggestCrop } from './reframe';
import { DurationPart, DurationProposal, EXTENSION, ImageRules, outputImageMime, proposeDuration, ratioBounds, rulesFor, skipReason, snap, targetSize, VideoRules } from './plan';

/**
 * Builds one platform rendition of an upload. The source file is only read (AR-4.1). Every output is
 * probed again and checked with validateVariant against the same profile before it is called ready
 * (AR-4.2); anything automatic is listed in `changes` with its rule ID (AR-0.2).
 */

export interface RenditionRequest {
  sourcePath: string;
  /** probe of the source, if already done */
  probe?: Probe;
  platform: string;
  format: string;
  /** folder for the output file */
  outDir: string;
  /** an approved cut window or split part (AR-4.6) */
  edit?: DurationPart;
  /** captions to burn in (ALL-12) */
  captions?: CaptionCue[];
  /** carousel items after the first: slide 1's ratio (AR-4.4) */
  aspect?: number;
  /** an owner-approved crop of the source, in its displayed pixels (ALL-14); applied before sizing */
  crop?: Box;
  /** share of the work done, 0 to 1, as the transcode runs; never goes backwards */
  onProgress?: (fraction: number) => void;
}

export interface RenditionResult {
  /** ready = file written and checked; needs_attention = the owner must choose or change something; failed = the output broke a limit */
  status: 'ready' | 'needs_attention' | 'failed';
  path?: string;
  probe?: Probe;
  changes: Change[];
  issues: Issue[];
  proposal?: DurationProposal;
  /** a crop the owner may approve instead of padding or to reach the playbook's ratio; never applied by itself (ALL-14) */
  reframe?: ReframeSuggestion;
}

// Encoder settings: quality choices, not platform limits.
const JPEG_QUALITIES = [90, 82, 74, 66];
const SHRINK_STEP = 0.85;
const MAX_SHRINKS = 10;
const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
/** share of the size cap a re-encode aims for, leaving room for container overhead */
const SIZE_HEADROOM = 0.9;
const SILENT_AUDIO = 'anullsrc=r=48000:cl=stereo';
/** ffmpeg's AAC bitrate for stereo when none is set; used only to estimate size */
const FFMPEG_AAC_DEFAULT_KBPS = 128;

const short = (mime: string) => mime.split('/')[1].toUpperCase();
const mb = (bytes: number) => `${Math.round(bytes / 100_000) / 10} MB`;
const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

const needsOwner = (issue: Issue, extra: Partial<RenditionResult> = {}): RenditionResult => ({ status: 'needs_attention', changes: [], issues: [issue], ...extra });

export async function renderRendition(req: RenditionRequest): Promise<RenditionResult> {
  const profile = getProfile(req.platform);
  if (!profile) return needsOwner({ ruleId: 'AR-4.9', severity: 'block', message: `No profile for ${req.platform}.` });
  const id = `${rulePrefix(profile.platform)}-F-${req.format}`;
  const probe = req.probe ?? (await probeMedia(req.sourcePath));
  const kind = probe.info.kind;
  const reason = skipReason(kind, profile, req.format);
  if (reason) return needsOwner({ ruleId: 'AR-4.9', severity: 'block', message: reason });

  const fmt = profile.formats[req.format as FormatId]!;
  assertLocalPath(req.sourcePath);
  // the name carries the source and every input, so two renditions never share a file
  const tag = createHash('sha1').update(JSON.stringify([req.sourcePath, req.platform, req.format, req.edit, req.aspect, req.captions, req.crop])).digest('hex').slice(0, 12);
  const stem = join(req.outDir, `${basename(req.sourcePath, extname(req.sourcePath))}.${req.platform}.${req.format}.${tag}`);

  let built: RenditionResult;
  try {
    built =
      kind === 'image'
        ? await renderImage(req, probe, rulesFor(fmt, 'image')!, profile, id, stem)
        : await renderVideo(req, probe, rulesFor(fmt, 'video')!, profile, id, stem);
  } catch (e) {
    // never leave a half-written file behind
    for (const ext of Object.values(EXTENSION)) if (existsSync(`${stem}.${ext}`)) unlinkSync(`${stem}.${ext}`);
    throw e;
  }
  if (built.status !== 'ready') return built;
  const rules = rulesFor(fmt, kind)!;

  // probe the output and assert it against the profile before calling it ready
  const out = await probeMedia(built.path!);
  const problems = [...mediaIssues(profile, req.format, out.info), ...encodingIssues(out, id, kind, rulesFor(fmt, kind))];
  if (req.aspect && Math.abs(out.info.width / out.info.height - req.aspect) > 0.005)
    problems.push({ ruleId: 'AR-4.4', severity: 'block', message: `Came out at ratio ${(out.info.width / out.info.height).toFixed(3)}, not slide 1's ${req.aspect.toFixed(3)}.` });
  if (problems.length) {
    unlinkSync(built.path!);
    return { status: 'failed', changes: built.changes, issues: problems };
  }
  // offer a crop when the picture was padded or the playbook prefers another ratio; the owner decides
  const r = req.crop ? undefined : reframeRatio(probe.info, rules, req.format, strategyFor(profile.platform), req.aspect);
  const middle = (req.edit?.startSec ?? 0) + (out.info.durationSec ?? 0) / 2;
  const reframe = r ? await suggestCrop(req.sourcePath, kind, probe.info, r, req.outDir, middle) : undefined;
  return { ...built, probe: out, ...(reframe ? { reframe } : {}) };
}

/**
 * The validator's format checks for this platform and format (the same code that gates scheduling).
 * The item is repeated up to the format's minimum count and the account type is one the format takes,
 * so what remains is about the file itself; every blocking format issue counts.
 */
function mediaIssues(profile: PlatformProfile, format: string, info: MediaInfo): Issue[] {
  const fmt = profile.formats[format as FormatId]!;
  const media = Array.from({ length: Math.max(1, fmt.minItems?.value ?? 1) }, () => info);
  const r = validateVariant(
    { platform: profile.platform, format: format as FormatId, caption: '', fields: {}, media, options: { accountType: fmt.accountTypes?.value[0] } },
    {
      profile,
      rulePrefix: rulePrefix(profile.platform),
      strategy: strategyFor(profile.platform),
      voice: { bannedChars: [], bannedPhrases: [] },
      siblings: [],
      recentHashes: new Set(),
      knownHandles: new Set(),
    },
  );
  const prefix = `${rulePrefix(profile.platform)}-F-`;
  return r.issues.filter((i) => i.severity === 'block' && i.ruleId.startsWith(prefix));
}

/** What the validator does not see: faststart, codecs and colour (AR-4.3, AR-4.5). */
function encodingIssues(p: Probe, id: string, kind: 'image' | 'video', rules?: ImageRules | VideoRules): Issue[] {
  const out: Issue[] = [];
  const bad = (message: string) => out.push({ ruleId: id, severity: 'block', message });
  if (kind === 'video') {
    const v = rules as VideoRules;
    if (p.info.mime !== 'video/mp4' || p.info.videoCodec !== 'h264') bad('Rendition is not an H.264 MP4.');
    if (p.faststart !== true) bad('Rendition does not have the index (moov) at the front.');
    if ((p.hasAudio || v.audioCodecs) && p.info.audioCodec !== 'aac') bad('Rendition audio is not AAC.');
  } else if (p.colorSpace !== 'srgb' || p.iccProfile) bad(`Rendition ${short(p.info.mime)} is not plain sRGB.`);
  return out;
}

// ---------- images ----------

async function renderImage(req: RenditionRequest, probe: Probe, rules: ImageRules, profile: PlatformProfile, id: string, stem: string): Promise<RenditionResult> {
  const where = `${profile.displayName} ${req.format}`;
  const src = probe.info;
  const mime = outputImageMime(src.mime, rules);
  if (!mime) return needsOwner({ ruleId: id, severity: 'block', message: `${where} takes ${rules.mimeTypes.value.join(', ')}, which cannot be written here.` });
  if (req.crop && cropProblem(req.crop, src)) return needsOwner({ ruleId: 'ALL-14', severity: 'block', message: cropProblem(req.crop, src)! });
  const base = req.crop ?? src;
  const size = targetSize(base, rules, { even: false, aspect: req.aspect });
  const meta = await sharp(req.sourcePath).metadata();
  if ((meta.pages ?? 1) > 1)
    return needsOwner({ ruleId: 'AR-4.9', severity: 'block', message: `This is an animated picture; only still pictures are converted, so it is skipped for ${where}. Upload it as a video instead.` });
  const flatten = meta.hasAlpha && (mime === 'image/jpeg');
  const changes: Change[] = [];
  const change = (ruleId: string, description: string) => changes.push({ ruleId, field: 'media', description });

  if (mime !== src.mime) change('AR-4.3', `Converted from ${short(src.mime)} to ${short(mime)}: ${where} takes ${rules.mimeTypes.value.map(short).join(', ')}.`);
  if (probe.colorSpace && probe.colorSpace !== 'srgb') change('AR-4.3', `Colours converted from ${probe.colorSpace.toUpperCase()} to sRGB.`);
  else if (probe.iccProfile) change('AR-4.3', 'Embedded colour profile applied and the colours saved as plain sRGB.');
  if (flatten) change('AR-4.3', 'Transparent areas filled with white: JPEG has no transparency.');

  const open = () => {
    let s = sharp(req.sourcePath).rotate();
    // rotate() first, so the crop is in displayed pixels
    if (req.crop) s = s.extract({ left: req.crop.x, top: req.crop.y, width: req.crop.width, height: req.crop.height });
    if (flatten) s = s.flatten({ background: '#ffffff' });
    return s;
  };
  // the full-quality canvas, before any size-cap step
  let canvas: Buffer;
  if (size.pad) {
    const sigma = Math.max(8, Math.round(Math.max(size.width, size.height) / 40));
    const bg = await open().resize(size.width, size.height, { fit: 'cover' }).blur(sigma).toBuffer();
    const fg = await open().resize(size.width, size.height, { fit: 'inside' }).toBuffer();
    canvas = await sharp(bg).composite([{ input: fg, gravity: 'centre' }]).toColourspace('srgb').png({ compressionLevel: 1 }).toBuffer();
    change(id, `Padded to ratio ${(size.width / size.height).toFixed(2)} with a blurred copy of the picture behind it; nothing was cropped.`);
  } else {
    canvas = await open().resize(size.width, size.height, { fit: 'fill' }).toColourspace('srgb').png({ compressionLevel: 1 }).toBuffer();
  }
  if (req.crop) change('ALL-14', `Cropped to ${req.crop.width}x${req.crop.height} at (${req.crop.x}, ${req.crop.y}), as you approved.`);
  if (size.width !== base.width || size.height !== base.height) change(id, `Resized from ${base.width}x${base.height} to ${size.width}x${size.height}.`);

  const encode = (input: Buffer, q: number) => {
    const s = sharp(input);
    if (mime === 'image/jpeg') return s.jpeg({ quality: q, optimiseCoding: true }).toBuffer();
    if (mime === 'image/webp') return s.webp({ quality: q }).toBuffer();
    if (mime === 'image/png') return s.png({ compressionLevel: 9 }).toBuffer();
    if (mime === 'image/avif') return s.avif({ quality: q }).toBuffer();
    if (mime === 'image/gif') return s.gif().toBuffer();
    return s.tiff({ quality: q }).toBuffer();
  };

  const cap = rules.maxBytes?.value;
  const lossy = mime !== 'image/png' && mime !== 'image/gif';
  let out = await encode(canvas, JPEG_QUALITIES[0]);
  let quality = JPEG_QUALITIES[0];
  for (const q of JPEG_QUALITIES.slice(1)) {
    if (!cap || out.length <= cap || !lossy) break;
    out = await encode(canvas, q);
    quality = q;
  }
  let width = size.width;
  for (let i = 0; cap && out.length > cap && i < MAX_SHRINKS; i++) {
    // aim straight for the cap (bytes scale with area), at least one SHRINK_STEP
    const factor = Math.min(SHRINK_STEP, Math.sqrt(cap / out.length) * 0.97);
    const next = snap(width * factor, size.width / size.height, rules, false, ratioBounds(rules, req.aspect));
    if (rules.minWidth && next.width < rules.minWidth.value) break;
    width = next.width;
    out = await encode(await sharp(canvas).resize(next.width, next.height, { fit: 'fill' }).toBuffer(), quality);
  }
  if (cap && out.length > cap)
    return needsOwner({ ruleId: id, severity: 'block', message: `Could not get the picture under ${where}'s ${mb(cap)} cap without going below its minimum size.` });
  if (lossy && quality !== JPEG_QUALITIES[0]) change(id, `Compressed to quality ${quality} to stay under ${mb(cap!)}.`);
  if (width !== size.width) change(id, `Scaled down to ${width} px wide to stay under ${mb(cap!)}.`);

  const path = `${stem}.${EXTENSION[mime]}`;
  writeFileSync(path, out);
  return { status: 'ready', path, changes, issues: [] };
}

// ---------- video ----------

interface VideoPlan {
  size: { width: number; height: number; pad: boolean };
  outFps?: number;
  silent: boolean;
  duration: number;
  overlays: Overlay[];
  /** the picture is already right: copy it, no re-encode */
  copyVideo: boolean;
  /** the sound is already right: copy it */
  copyAudio: boolean;
}

async function renderVideo(req: RenditionRequest, probe: Probe, rules: VideoRules, profile: PlatformProfile, id: string, stem: string): Promise<RenditionResult> {
  const where = `${profile.displayName} ${req.format}`;
  const src = probe.info;
  const total = src.durationSec!;
  const changes: Change[] = [];
  const change = (ruleId: string, description: string) => changes.push({ ruleId, field: 'media', description });

  const edit = req.edit;
  if (edit && !(edit.startSec >= 0 && edit.endSec > edit.startSec && edit.endSec <= total + 0.05))
    return needsOwner({ ruleId: 'AR-4.6', severity: 'block', message: `The chosen window ${clock(edit.startSec)} to ${clock(edit.endSec)} is outside the ${clock(total)} video.` });
  const duration = edit ? Math.min(edit.endSec, total) - edit.startSec : total;
  const proposal = proposeDuration({ ...src, durationSec: Math.round(duration * 1000) / 1000 }, profile, req.format);
  if (proposal) return needsOwner({ ruleId: proposal.ruleId, severity: 'block', message: proposal.message }, { proposal });

  if (req.crop && cropProblem(req.crop, src)) return needsOwner({ ruleId: 'ALL-14', severity: 'block', message: cropProblem(req.crop, src)! });
  const base = req.crop ?? src;
  const size = targetSize(base, rules, { even: true });
  let overlays: Overlay[] = [];
  if (req.captions?.length) {
    const zone = profile.formats[req.format as FormatId]!.safeZone?.value;
    if (!zone) return needsOwner({ ruleId: 'ALL-12', severity: 'block', message: `No safe zone is recorded for ${where}, so burned-in captions are not offered there.` });
    const made = await captionOverlays(req.captions, { ...size, durationSec: duration }, zone as SafeZone, req.outDir, basename(stem));
    if ('message' in made) return needsOwner({ ruleId: 'ALL-12', severity: 'block', message: made.message });
    overlays = made.overlays;
  }

  const fps = src.fps!;
  const outFps = rules.minFps && fps < rules.minFps.value ? Math.ceil(rules.minFps.value) : rules.maxFps && fps > rules.maxFps.value ? Math.floor(rules.maxFps.value) : undefined;
  const minKbps = rules.minAudioKbps?.value;
  const audioRateLow = !!minKbps && (probe.audioKbps ?? 0) < minKbps;
  const plan: VideoPlan = {
    size,
    outFps,
    duration,
    overlays,
    silent: !probe.hasAudio && !!rules.audioCodecs,
    copyVideo:
      !edit && !req.crop && !overlays.length && !size.pad && size.width === src.width && size.height === src.height &&
      probe.rotation === 0 && !outFps && src.videoCodec === 'h264' && probe.pixFmt === 'yuv420p',
    copyAudio: !edit && probe.hasAudio && src.audioCodec === 'aac' && !audioRateLow,
  };

  const path = `${stem}.mp4`;
  // a second, size-capped pass reports into what is left, so progress never goes backwards
  let done = 0;
  let from = 0;
  const onTime = req.onProgress
    ? (sec: number) => {
        const next = from + (1 - from) * Math.min(1, Math.max(0, sec / duration)) * 0.99;
        if (next > done) req.onProgress!((done = next));
      }
    : undefined;
  try {
    await ffmpeg([...videoArgs(req, probe, rules, plan), ...(plan.copyVideo ? ['-c:v', 'copy'] : X264), '-f', 'mp4', path], onTime);
    const cap = rules.maxBytes?.value;
    if (cap && statSync(path).size > cap) {
      const audioBps = probe.hasAudio || plan.silent ? (minKbps ?? FFMPEG_AAC_DEFAULT_KBPS) * 1000 : 0;
      const kbps = Math.floor(((cap * 8 * SIZE_HEADROOM) / duration - audioBps) / 1000);
      if (kbps <= 0) {
        unlinkSync(path);
        return needsOwner({ ruleId: id, severity: 'block', message: `The video cannot fit ${where}'s ${mb(cap)} cap at this length. Choose a shorter cut.` });
      }
      plan.copyVideo = false;
      const crfless = X264.filter((a, i) => a !== '-crf' && X264[i - 1] !== '-crf');
      from = done;
      await ffmpeg([...videoArgs(req, probe, rules, plan), ...crfless, '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`, '-f', 'mp4', path], onTime);
      change(id, `Video bitrate lowered to ${kbps} kbps to stay under ${mb(cap)}.`);
    }
  } finally {
    for (const o of overlays) if (existsSync(o.path)) unlinkSync(o.path);
  }

  const withAudio = probe.hasAudio || plan.silent;
  const reasons = [
    src.mime !== 'video/mp4' && `the container was ${short(src.mime)}`,
    src.videoCodec !== 'h264' && `the picture was ${src.videoCodec}`,
    probe.hasAudio && src.audioCodec !== 'aac' && `the sound was ${src.audioCodec}`,
    probe.rotation !== 0 && `the ${probe.rotation} degree rotation flag was applied to the picture`,
    !probe.faststart && 'the index (moov) was moved to the front',
  ].filter(Boolean);
  const copied = plan.copyVideo && (plan.copyAudio || !probe.hasAudio) ? ' Picture and sound are copied unchanged.' : '';
  if (reasons.length) change('AR-4.5', `Saved as MP4 (H.264${withAudio ? ', AAC' : ''}): ${reasons.join('; ')}.${copied}`);
  if (edit) change('AR-4.6', `Cut to ${clock(edit.startSec)} to ${clock(edit.endSec)}, as you approved.`);
  if (size.pad) change(id, `Padded to ratio ${(size.width / size.height).toFixed(4)} with a blurred copy of the picture behind it; nothing was cropped.`);
  if (req.crop) change('ALL-14', `Cropped to ${req.crop.width}x${req.crop.height} at (${req.crop.x}, ${req.crop.y}), as you approved.`);
  if (size.width !== base.width || size.height !== base.height) change(id, `Resized from ${base.width}x${base.height} to ${size.width}x${size.height}.`);
  if (outFps) change(id, `Frame rate changed from ${fps} to ${outFps} fps: ${where} takes ${rules.minFps?.value ?? 0} to ${rules.maxFps?.value ?? 'any'} fps.`);
  if (probe.hasAudio && src.audioCodec === 'aac' && audioRateLow) change(id, `Sound re-encoded at ${minKbps} kbps: ${where} expects at least ${minKbps} kbps.`);
  if (plan.silent) change(id, `A silent audio track was added because ${where} expects AAC audio. No sound was added.`);
  if (overlays.length) change('ALL-12', `Captions burned in inside the safe zone (${overlays.length} cue${overlays.length === 1 ? '' : 's'}).`);
  return { status: 'ready', path, changes, issues: [] };
}

/** ffmpeg inputs, picture filters and sound settings; the caller adds the picture codec flags. */
function videoArgs(req: RenditionRequest, probe: Probe, rules: VideoRules, p: VideoPlan): string[] {
  const { width: W, height: H } = p.size;
  const inputs = [...(req.edit ? ['-ss', String(req.edit.startSec), '-t', String(p.duration)] : []), '-i', req.sourcePath];
  if (p.silent) inputs.push('-f', 'lavfi', '-t', String(p.duration), '-i', SILENT_AUDIO);
  const firstOverlay = p.silent ? 2 : 1;
  for (const ov of p.overlays) inputs.push('-i', ov.path);

  let video: string[];
  if (p.copyVideo) video = ['-map', '0:v:0'];
  else {
    const blur = Math.max(8, Math.round(Math.max(W, H) / 40));
    const c = req.crop;
    const graph: string[] = [
      `[0:v]${c ? `crop=${c.width}:${c.height}:${c.x}:${c.y}` : 'null'}[src]`,
      p.size.pad
        ? `[src]split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=${blur}[bg];[b]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2[base]`
        : `[src]scale=${W}:${H}[base]`,
      `[base]setsar=1${p.outFps ? `,fps=${p.outFps}` : ''},format=yuv420p[v0]`,
    ];
    p.overlays.forEach((ov, i) => graph.push(`[v${i}][${firstOverlay + i}:v]overlay=x=${ov.x}:y=${ov.y}:enable='between(t,${ov.startSec},${ov.endSec})'[v${i + 1}]`));
    video = ['-filter_complex', graph.join(';'), '-map', `[v${p.overlays.length}]`];
  }

  let audio: string[] = [];
  if (probe.hasAudio || p.silent) {
    const encode = ['-c:a', 'aac', ...(rules.minAudioKbps ? ['-b:a', `${rules.minAudioKbps.value}k`] : []), '-ar', '48000'];
    audio = ['-map', probe.hasAudio ? '0:a:0' : '1:a:0', ...(p.copyAudio ? ['-c:a', 'copy'] : encode)];
  }
  return [...inputs, ...video, ...audio, '-t', String(p.duration), '-movflags', '+faststart'];
}
