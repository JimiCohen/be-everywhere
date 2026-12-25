/**
 * Wall-clock scheduling (AR-2.4, AR-2.5). A schedule is stored as IANA time
 * zone + local wall-clock time + the computed UTC instant. Daylight saving:
 * a time in the spring-forward gap moves to the first valid instant after the
 * gap; a time in the fall-back overlap fires once, on the first occurrence.
 * Repeats step the local date, never "24 h in milliseconds".
 */

export class InvalidScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidScheduleError';
  }
}

export interface Schedule {
  timeZone: string;
  /** YYYY-MM-DDTHH:mm in `timeZone` */
  localTime: string;
  dueAt: Date;
  /** set when daylight saving moved or disambiguated the instant */
  adjusted: 'gap' | 'overlap' | null;
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const MINUTE = 60_000;
const DAY = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True for IANA names such as Europe/London (and UTC); offsets like "GMT+2" are refused. */
export function isIanaTimeZone(timeZone: string): boolean {
  if (timeZone !== 'UTC' && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(timeZone)) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

function assertTimeZone(timeZone: string) {
  if (!isIanaTimeZone(timeZone)) {
    throw new InvalidScheduleError(`"${timeZone}" is not an IANA time zone such as Europe/London.`);
  }
}

/** Local wall-clock time as if it were UTC, in ms. */
function parseLocal(localTime: string): number {
  const m = LOCAL_RE.exec(localTime);
  if (!m) throw new InvalidScheduleError(`"${localTime}" is not a time like 2027-01-15T09:00.`);
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi);
  if (formatNaive(ms) !== localTime) {
    throw new InvalidScheduleError(`"${localTime}" is not a real date and time.`);
  }
  return ms;
}

function formatNaive(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

/** The wall-clock time at `instantMs` in `timeZone`, as if it were UTC, in ms. */
function wallMs(instantMs: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(instantMs))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

function offsetAt(instantMs: number, timeZone: string): number {
  return wallMs(Math.floor(instantMs / MINUTE) * MINUTE, timeZone) - Math.floor(instantMs / MINUTE) * MINUTE;
}

export function utcToWallClock(instant: Date, timeZone: string): string {
  assertTimeZone(timeZone);
  return formatNaive(wallMs(instant.getTime(), timeZone));
}

export function wallClockToUtc(localTime: string, timeZone: string): { utc: Date; adjusted: Schedule['adjusted'] } {
  assertTimeZone(timeZone);
  const local = parseLocal(localTime);
  const offBefore = offsetAt(local - DAY, timeZone);
  const offAfter = offsetAt(local + DAY, timeZone);
  const candidates = [...new Set([local - offBefore, local - offAfter])].sort((a, b) => a - b);
  const valid = candidates.filter((c) => wallMs(c, timeZone) === local);

  if (valid.length > 0) {
    return { utc: new Date(valid[0]), adjusted: valid.length > 1 ? 'overlap' : null };
  }

  // In the gap: find the first instant that uses the offset after the change.
  let lo = Math.min(...candidates);
  let hi = Math.max(...candidates);
  while (hi - lo > MINUTE) {
    const mid = Math.floor((lo + hi) / 2 / MINUTE) * MINUTE;
    if (offsetAt(mid, timeZone) === offAfter) hi = mid;
    else lo = mid;
  }
  return { utc: new Date(hi), adjusted: 'gap' };
}

export function scheduleFor(localTime: string, timeZone: string): Schedule {
  const { utc, adjusted } = wallClockToUtc(localTime, timeZone);
  return { timeZone, localTime, dueAt: utc, adjusted };
}

export interface Occurrence extends Schedule {
  /** the local date; with the post and the integration it makes the unique publish key (AR-2.3) */
  occurrenceKey: string;
}

/** `count` occurrences every `everyDays` local days, at the same wall-clock time. */
export function dailyOccurrences(firstLocalTime: string, timeZone: string, count: number, everyDays = 1): Occurrence[] {
  const first = parseLocal(firstLocalTime);
  const out: Occurrence[] = [];
  for (let i = 0; i < count; i++) {
    const localTime = formatNaive(first + i * everyDays * DAY);
    out.push({ ...scheduleFor(localTime, timeZone), occurrenceKey: localTime.slice(0, 10) });
  }
  return out;
}
