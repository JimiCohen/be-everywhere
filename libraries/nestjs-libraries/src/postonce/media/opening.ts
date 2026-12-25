import { strategyFor } from '../profiles/strategy';
import type { Issue, PlatformStrategy } from '../validators/types';
import { ruleActive } from '../validators/validate';
import { ffmpeg, Probe, probeMedia } from './ffmpeg';

/**
 * ALL-11 opening checks and cover frames. Thresholds (how long an opening may stay black, still or
 * silent, and how much of the start is looked at) are playbook data in strategy.json.
 */

// Detector settings: what counts as black, still and silent. Tuning, not platform limits.
const BLACK_PIXEL_THRESHOLD = 0.98;
const FREEZE_NOISE = '-60dB';
const SILENCE_NOISE = '-50dB';
/** an event starting this close to 0 s counts as the opening */
const START_TOLERANCE_SEC = 0.05;

interface Opening {
  /** seconds of black from 0 s, if the video opens on black */
  black?: number;
  /** seconds without movement from 0 s */
  frozen?: number;
  /** seconds of silence from 0 s; Infinity when there is no audio stream */
  silent?: number;
}

const num = (s: string, key: string) => {
  const m = new RegExp(`${key}[:=]\\s*(-?[\\d.]+)`).exec(s);
  return m ? Number(m[1]) : undefined;
};

/** Runs the black, freeze and silence detectors over the first `windowSec` seconds. */
async function detectOpening(path: string, probe: Probe, windowSec: number, minSec: number): Promise<Opening> {
  const window = Math.min(windowSec, probe.info.durationSec ?? windowSec);
  const { stderr } = await ffmpeg([
    '-t', String(window), '-i', path,
    '-vf', `blackdetect=d=${minSec / 4}:pic_th=${BLACK_PIXEL_THRESHOLD},freezedetect=n=${FREEZE_NOISE}:d=${minSec / 4}`,
    ...(probe.hasAudio ? ['-af', `silencedetect=noise=${SILENCE_NOISE}:d=${minSec / 4}`] : ['-an']),
    '-f', 'null', '-',
  ]);
  const lines = stderr.split('\n');
  const out: Opening = {};

  const black = lines.find((l) => l.includes('black_start'));
  if (black && (num(black, 'black_start') ?? 1) <= START_TOLERANCE_SEC) out.black = num(black, 'black_end') ?? window;

  const freezeStart = lines.find((l) => l.includes('freeze_start'));
  if (freezeStart && (num(freezeStart, 'freeze_start') ?? 1) <= START_TOLERANCE_SEC) {
    const end = lines.find((l) => l.includes('freeze_end'));
    out.frozen = end ? num(end, 'freeze_end') ?? window : window;
  }

  if (!probe.hasAudio) out.silent = Infinity;
  else {
    const start = lines.find((l) => l.includes('silence_start'));
    if (start && (num(start, 'silence_start') ?? 1) <= START_TOLERANCE_SEC) {
      const end = lines.find((l) => l.includes('silence_end'));
      out.silent = end ? num(end, 'silence_end') ?? window : window;
    }
  }
  return out;
}

function openingRule(strategy: PlatformStrategy) {
  const rule = strategy['ALL-11'];
  const maxSec = rule?.openingMaxSec;
  const windowSec = rule?.openingWindowSec;
  if (typeof maxSec !== 'number' || typeof windowSec !== 'number') throw new Error('ALL-11 needs openingMaxSec and openingWindowSec in strategy.json.');
  return { rule, maxSec, windowSec };
}

const secs = (n: number) => `${Math.round(n * 10) / 10} s`;

/**
 * Flags a short vertical video whose opening stays black, still or silent longer than the playbook
 * allows. Warnings only (a DEFAULT rule). `contentStartSec` is where the first real picture starts.
 */
export async function checkOpening(
  path: string,
  probe: Probe,
  strategy: PlatformStrategy,
  overrides?: Record<string, boolean>,
): Promise<{ issues: Issue[]; contentStartSec: number }> {
  const { rule, maxSec, windowSec } = openingRule(strategy);
  const vertical = probe.info.kind === 'video' && probe.info.height > probe.info.width;
  if (!vertical || !ruleActive('ALL-11', rule, overrides)) return { issues: [], contentStartSec: 0 };

  const o = await detectOpening(path, probe, windowSec, maxSec);
  const issues: Issue[] = [];
  const warn = (message: string) => issues.push({ ruleId: 'ALL-11', severity: 'warn', message });
  if (o.black !== undefined && o.black > maxSec) warn(`Opens on ${secs(o.black)} of black. Start on the first real frame.`);
  const stillPastBlack = (o.frozen ?? 0) - (o.black ?? 0);
  if (o.frozen !== undefined && stillPastBlack > maxSec) warn(`The first ${secs(o.frozen)} do not move, like a static logo or title card.`);
  if (o.silent === Infinity) warn('The video has no sound, so the opening is silent.');
  else if (o.silent !== undefined && o.silent > maxSec) warn(`Opens on ${secs(o.silent)} of silence.`);
  return { issues, contentStartSec: o.black ?? 0 };
}

/**
 * Writes one JPEG frame as the cover. By default the first frame after any black opening (the ALL-11
 * window and threshold), so a cover is never black; the owner can pick any time inside the video.
 */
export async function extractCover(path: string, outPath: string, atSec?: number, strategy: PlatformStrategy = strategyFor('')): Promise<{ path: string; atSec: number }> {
  const probe = await probeMedia(path);
  const duration = probe.info.durationSec ?? 0;
  let at = atSec;
  if (at !== undefined) {
    if (!(at >= 0 && at < duration)) throw new Error(`The cover time ${at} s is past the end of the ${duration} s video.`);
  } else {
    const { maxSec, windowSec } = openingRule(strategy);
    const o = await detectOpening(path, probe, windowSec, maxSec);
    // a frame just after the black ends; stay inside the video
    at = Math.min(o.black !== undefined ? o.black + START_TOLERANCE_SEC : 0, Math.max(0, duration - 0.1));
  }
  await ffmpeg(['-ss', String(at), '-i', path, '-frames:v', '1', '-q:v', '2', '-f', 'image2', outPath]);
  return { path: outPath, atSec: at };
}
