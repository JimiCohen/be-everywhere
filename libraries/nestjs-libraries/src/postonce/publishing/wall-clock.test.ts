import { describe, expect, it } from 'vitest';
import {
  InvalidScheduleError,
  dailyOccurrences,
  scheduleFor,
  utcToWallClock,
  wallClockToUtc,
} from './wall-clock';

const iso = (d: Date) => d.toISOString().replace(':00.000Z', 'Z');

describe('AR-2.4 IANA time zone and wall-clock storage', () => {
  it.each([
    ['America/New_York', '2027-01-15T09:00', '2027-01-15T14:00Z'],
    ['America/New_York', '2027-07-15T09:00', '2027-07-15T13:00Z'],
    ['Europe/London', '2027-01-15T09:00', '2027-01-15T09:00Z'],
    ['Europe/London', '2027-07-15T09:00', '2027-07-15T08:00Z'],
    ['Asia/Kolkata', '2027-01-15T09:00', '2027-01-15T03:30Z'],
    ['Asia/Kolkata', '2027-07-15T09:00', '2027-07-15T03:30Z'],
    ['Asia/Kathmandu', '2027-01-15T09:00', '2027-01-15T03:15Z'],
    ['Asia/Kathmandu', '2027-07-15T00:10', '2027-07-14T18:25Z'],
  ])('AR-2.4 %s %s is %s', (tz, local, expected) => {
    const s = scheduleFor(local, tz);
    expect(iso(s.dueAt)).toBe(expected);
    // all three are stored side by side
    expect(s.timeZone).toBe(tz);
    expect(s.localTime).toBe(local);
    expect(utcToWallClock(s.dueAt, tz)).toBe(local);
  });

  it('AR-2.4 rejects a time zone that is not IANA', () => {
    expect(() => scheduleFor('2027-01-15T09:00', 'EST5EDT-ish')).toThrow(InvalidScheduleError);
    expect(() => scheduleFor('2027-01-15T09:00', 'GMT+2')).toThrow(InvalidScheduleError);
  });

  it('AR-2.4 rejects a malformed or impossible wall-clock time', () => {
    expect(() => scheduleFor('2027-02-30T09:00', 'Europe/London')).toThrow(InvalidScheduleError);
    expect(() => scheduleFor('2027-01-15 09:00', 'Europe/London')).toThrow(InvalidScheduleError);
    expect(() => scheduleFor('2027-01-15T24:00', 'Europe/London')).toThrow(InvalidScheduleError);
  });
});

describe('AR-2.5 daylight saving transitions', () => {
  it('AR-2.5 spring-forward gap in New York shifts to the first valid instant (03:00 EDT)', () => {
    const r = wallClockToUtc('2027-03-14T02:30', 'America/New_York');
    expect(iso(r.utc)).toBe('2027-03-14T07:00Z');
    expect(r.adjusted).toBe('gap');
    expect(utcToWallClock(r.utc, 'America/New_York')).toBe('2027-03-14T03:00');
  });

  it('AR-2.5 spring-forward gap in London shifts to 02:00 BST', () => {
    const r = wallClockToUtc('2027-03-28T01:30', 'Europe/London');
    expect(iso(r.utc)).toBe('2027-03-28T01:00Z');
    expect(r.adjusted).toBe('gap');
  });

  it('AR-2.5 fall-back overlap in New York fires on the first occurrence (EDT)', () => {
    const r = wallClockToUtc('2027-11-07T01:30', 'America/New_York');
    expect(iso(r.utc)).toBe('2027-11-07T05:30Z');
    expect(r.adjusted).toBe('overlap');
  });

  it('AR-2.5 fall-back overlap in London fires on the first occurrence (BST)', () => {
    const r = wallClockToUtc('2027-10-31T01:30', 'Europe/London');
    expect(iso(r.utc)).toBe('2027-10-31T00:30Z');
    expect(r.adjusted).toBe('overlap');
  });

  it('AR-2.5 an ordinary time is not adjusted', () => {
    expect(wallClockToUtc('2027-11-07T03:30', 'America/New_York').adjusted).toBeNull();
  });

  it('AR-2.5 a daily post at 02:30 across spring-forward keeps one instant per day and never drifts', () => {
    const occ = dailyOccurrences('2027-03-13T02:30', 'America/New_York', 3);
    expect(occ.map((o) => o.occurrenceKey)).toEqual(['2027-03-13', '2027-03-14', '2027-03-15']);
    expect(occ.map((o) => iso(o.dueAt))).toEqual(['2027-03-13T07:30Z', '2027-03-14T07:00Z', '2027-03-15T06:30Z']);
    // the stored wall-clock time stays what the owner chose
    expect(occ.map((o) => o.localTime)).toEqual(['2027-03-13T02:30', '2027-03-14T02:30', '2027-03-15T02:30']);
  });

  it('AR-2.5 a daily post at 01:30 across fall-back fires once on the overlap day', () => {
    const occ = dailyOccurrences('2027-11-06T01:30', 'America/New_York', 3);
    expect(occ.map((o) => iso(o.dueAt))).toEqual(['2027-11-06T05:30Z', '2027-11-07T05:30Z', '2027-11-08T06:30Z']);
    expect(new Set(occ.map((o) => o.occurrenceKey)).size).toBe(3);
  });

  it('AR-2.5 adding 24 h in milliseconds (the upstream repeat bug) would drift; occurrences do not', () => {
    const occ = dailyOccurrences('2027-11-06T09:00', 'America/New_York', 2);
    const naive = new Date(occ[0].dueAt.getTime() + 24 * 3600 * 1000);
    expect(utcToWallClock(naive, 'America/New_York')).toBe('2027-11-07T08:00');
    expect(utcToWallClock(occ[1].dueAt, 'America/New_York')).toBe('2027-11-07T09:00');
  });
});
