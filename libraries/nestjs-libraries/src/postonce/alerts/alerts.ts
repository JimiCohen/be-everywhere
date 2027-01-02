import { scheduleFor, utcToWallClock, type Schedule } from '../publishing/wall-clock';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

/**
 * Alert payloads (AR-2.8, AR-2.11, AR-2.14, AR-3.3, AR-3.4). Alerts are written
 * to `PostOnceAlert` in the same transaction as the state change that caused
 * them (an outbox), one row per channel, then sent by the alert dispatcher.
 * Nothing fails only in a log.
 */

export const ALERT_CHANNELS = ['email', 'push', 'in_app'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

export type AlertKind =
  | 'publish_failed'
  | 'needs_attention'
  | 'preflight_failed'
  | 'connection_broken'
  | 'token_expiring'
  | 'scheduler_stale';

export interface AlertAction {
  kind: 'retry' | 'reschedule' | 'reconnect' | 'open';
  label: string;
  url: string;
}

export interface AlertPayload {
  title: string;
  reason: string;
  userHint?: string;
  platformName?: string;
  dueAt?: string;
  problems?: PreflightProblem[];
  actions: AlertAction[];
}

export interface AlertInput {
  organizationId: string;
  kind: AlertKind;
  channel: AlertChannel;
  targetId?: string;
  integrationId?: string;
  /** one row per event and channel; a repeated write is ignored */
  dedupeKey: string;
  payload: AlertPayload;
}

export interface PreflightProblem {
  check: 'token' | 'rendition' | 'quota' | 'variant';
  reason: string;
  userHint: string;
}

interface TargetRef {
  id: string;
  organizationId: string;
  integrationId: string;
}

const failureUrl = (baseUrl: string, targetId: string, action?: string) =>
  `${baseUrl}/postonce/failures?target=${encodeURIComponent(targetId)}${action ? `&action=${action}` : ''}`;

/** Accounts are reconnected from the channel list. AR-3.8 (straight to the consent screen) lands with the Accounts screen. */
const reconnectAction = (baseUrl: string): AlertAction => ({ kind: 'reconnect', label: 'Reconnect the account', url: `${baseUrl}/launches` });

function targetActions(baseUrl: string, targetId: string, reconnect: boolean): AlertAction[] {
  return [
    { kind: 'retry', label: 'Retry now', url: failureUrl(baseUrl, targetId, 'retry') },
    { kind: 'reschedule', label: 'Reschedule to the next open slot', url: failureUrl(baseUrl, targetId, 'reschedule') },
    ...(reconnect ? [reconnectAction(baseUrl)] : []),
  ];
}

function perChannel(
  base: Omit<AlertInput, 'channel' | 'dedupeKey'>,
  dedupePrefix: string,
): AlertInput[] {
  return ALERT_CHANNELS.map((channel) => ({ ...base, channel, dedupeKey: `${dedupePrefix}:${channel}` }));
}

export function failureAlerts(input: {
  target: TargetRef;
  platformName: string;
  reason: string;
  userHint: string;
  reconnect: boolean;
  baseUrl: string;
  /** what makes this event unique, usually the attempt ID */
  eventKey: string;
  kind?: 'publish_failed' | 'needs_attention';
}): AlertInput[] {
  const kind = input.kind ?? 'publish_failed';
  return perChannel(
    {
      organizationId: input.target.organizationId,
      kind,
      targetId: input.target.id,
      integrationId: input.target.integrationId,
      payload: {
        title: kind === 'publish_failed' ? `Your ${input.platformName} post did not go out` : `Your ${input.platformName} post needs a look`,
        reason: input.reason,
        userHint: input.userHint,
        platformName: input.platformName,
        actions: targetActions(input.baseUrl, input.target.id, input.reconnect),
      },
    },
    `${kind}:${input.target.id}:${input.eventKey}`,
  );
}

export function preflightAlerts(input: {
  target: TargetRef & { approvedContentHash?: string | null };
  platformName: string;
  stage: 'day' | 'final';
  dueAt: Date;
  problems: PreflightProblem[];
  baseUrl: string;
}): AlertInput[] {
  const when = input.stage === 'day' ? 'tomorrow' : 'in 15 minutes';
  const reconnect = input.problems.some((p) => p.check === 'token');
  return perChannel(
    {
      organizationId: input.target.organizationId,
      kind: 'preflight_failed',
      targetId: input.target.id,
      integrationId: input.target.integrationId,
      payload: {
        // it is still tried at its time, so this never says it will not go out (D-171)
        title: `Your ${input.platformName} post ${when} may not go out`,
        reason: input.problems.map((p) => p.reason).join(' '),
        userHint: input.problems.map((p) => p.userHint).join(' '),
        platformName: input.platformName,
        dueAt: input.dueAt.toISOString(),
        problems: input.problems,
        // the post is waiting, so it is in Schedule, not among the failures: nothing to retry yet (D-171)
        actions: [
          ...(reconnect ? [reconnectAction(input.baseUrl)] : []),
          { kind: 'open', label: 'See the post in Schedule', url: `${input.baseUrl}/postonce/schedule` },
        ],
      },
    },
    // other words are another version, with a warning of its own (D-226)
    `preflight:${input.target.id}:${input.stage}:${input.dueAt.toISOString()}${input.target.approvedContentHash ? `:${input.target.approvedContentHash}` : ''}`,
  );
}

export function connectionAlerts(input: {
  organizationId: string;
  integrationId: string;
  platformName: string;
  kind: 'connection_broken' | 'token_expiring';
  reason: string;
  userHint?: string;
  eventKey: string;
  baseUrl: string;
}): AlertInput[] {
  return perChannel(
    {
      organizationId: input.organizationId,
      kind: input.kind,
      integrationId: input.integrationId,
      payload: {
        title:
          input.kind === 'connection_broken'
            ? `Your ${input.platformName} account is disconnected`
            : `Your ${input.platformName} connection expires soon`,
        reason: input.reason,
        userHint: input.userHint ?? `Reconnect your ${input.platformName} account so scheduled posts keep going out.`,
        platformName: input.platformName,
        actions: [reconnectAction(input.baseUrl)],
      },
    },
    `${input.kind}:${input.integrationId}:${input.eventKey}`,
  );
}

export function schedulerStaleAlerts(input: { organizationId: string; lastRunAt: Date | null; eventKey: string; baseUrl: string }): AlertInput[] {
  return perChannel(
    {
      organizationId: input.organizationId,
      kind: 'scheduler_stale',
      payload: {
        title: `${BRAND.name} has stopped checking your schedule`,
        reason: input.lastRunAt
          ? `The scheduler last ran at ${input.lastRunAt.toISOString()} and has not run since.`
          : 'The scheduler has never run on this server.',
        userHint: `Scheduled posts will not go out until it runs again. ${BRAND.name} is trying to restart it.`,
        actions: [{ kind: 'open', label: 'Open the Failure centre', url: `${input.baseUrl}/postonce/failures` }],
      },
    },
    `scheduler_stale:${input.eventKey}`,
  );
}

/**
 * The next posting time of the account after `now` that no other post on the
 * account already uses (AR-2.14). Posting times keep upstream's meaning:
 * minutes of the UTC day (`Integration.postingTimes`, read that way by the
 * calendar too). The slot's local time is then shown in the target's time
 * zone. With no posting times, every full hour of the target's clock counts.
 */
export function nextOpenSlot(input: {
  postingTimes: { time: number }[];
  timeZone: string;
  now: Date;
  taken: Date[];
  searchDays?: number;
}): Schedule {
  const taken = new Set(input.taken.map((d) => Math.floor(d.getTime() / 60_000)));
  const free = (at: Date) => at.getTime() > input.now.getTime() && !taken.has(Math.floor(at.getTime() / 60_000));
  const days = input.searchDays ?? 60;
  const minutes = [...new Set(input.postingTimes.map((p) => p.time))].filter((t) => Number.isInteger(t) && t >= 0 && t < 1440).sort((a, b) => a - b);

  if (minutes.length) {
    const startDay = Date.parse(`${input.now.toISOString().slice(0, 10)}T00:00:00Z`);
    for (let day = 0; day < days; day++) {
      for (const m of minutes) {
        const at = new Date(startDay + day * 86_400_000 + m * 60_000);
        if (free(at)) return { timeZone: input.timeZone, localTime: utcToWallClock(at, input.timeZone), dueAt: at, adjusted: null };
      }
    }
  } else {
    const today = utcToWallClock(input.now, input.timeZone).slice(0, 10);
    const startDay = Date.parse(`${today}T00:00:00Z`);
    for (let day = 0; day < days; day++) {
      const date = new Date(startDay + day * 86_400_000).toISOString().slice(0, 10);
      for (let h = 0; h < 24; h++) {
        const s = scheduleFor(`${date}T${String(h).padStart(2, '0')}:00`, input.timeZone);
        if (free(s.dueAt)) return s;
      }
    }
  }
  throw new Error('No open slot found in the search window.');
}

/**
 * Hosts of the browser push services (Chrome/Edge via FCM, Firefox, Safari,
 * Windows). The server POSTs to a subscription's endpoint, so any other host
 * is refused: a user must not be able to make the server call an arbitrary URL.
 */
const PUSH_SERVICE_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export function isPushServiceEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !url.port && PUSH_SERVICE_HOSTS.some((h) => h.test(url.hostname));
}
