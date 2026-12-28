// Calendar and clock arithmetic in a named zone, for the job form: a date and a
// time typed by a person, the instant they mean, and the next time a cron
// expression fires. Pure, and built on Intl, so it handles daylight saving the
// way the server's scheduler does: a wall time that does not exist (the hour
// clocks go forward over) has no instant, and one that happens twice is the
// first of the two.

import { wallClockIn, zonedWallToEpoch } from '@patch/wire';

const pad = (n: number): string => String(n).padStart(2, '0');

/** The zone the wire reads from an absent `timezone`, and what an account with none set means. */
export const zoneOrUtc = (zone: string | undefined): string =>
  zone === undefined || zone === '' ? 'UTC' : zone;

export interface Day {
  y: number;
  m: number;
  d: number;
}

export function parseDay(date: string): Day | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const day = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  const back = new Date(Date.UTC(day.y, day.m - 1, day.d));
  const same =
    back.getUTCFullYear() === day.y &&
    back.getUTCMonth() === day.m - 1 &&
    back.getUTCDate() === day.d;
  return same ? day : null;
}

export const formatDay = ({ y, m, d }: Day): string =>
  `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`;

/** Is `date` (`YYYY-MM-DD`) a day that exists in the calendar? 31 April and 29 February 2027 are not. */
export const isRealDate = (date: string): boolean => parseDay(date) !== null;

export function parseClock(time: string): { h: number; min: number } | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return m ? { h: Number(m[1]), min: Number(m[2]) } : null;
}

/** `date` moved by `days` calendar days. The calendar, not 24-hour blocks: a month end rolls over as it should. */
export function addDays(date: string, days: number): string {
  const day = parseDay(date);
  if (!day) throw new Error(`addDays: not a date: ${date}`);
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + days));
  return formatDay({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
}

/** 1 (Monday) to 7 (Sunday), the numbering a run window uses. */
export function isoWeekday(date: string): number {
  const day = parseDay(date);
  if (!day) throw new Error(`isoWeekday: not a date: ${date}`);
  const w = new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay();
  return w === 0 ? 7 : w;
}

/**
 * The instant a wall clock in `zone` shows `date` at `time`. Null when it never
 * does there (the missing hour of a spring-forward day), or the text is not a
 * date and a time. A time that happens twice is the first one.
 */
export function wallToInstant(date: string, time: string, zone: string): number | null {
  const day = parseDay(date);
  const clock = parseClock(time);
  if (!day || !clock) return null;
  const wall = Date.UTC(day.y, day.m - 1, day.d, clock.h, clock.min);
  const instant = zonedWallToEpoch(wall, zone);
  const shown = wallClockIn(instant, zone);
  return shown.day === date && shown.time === time ? instant : null;
}

/** The calendar day and `HH:MM` that `zone` shows at `instant`. */
export const wallOf = (instant: number, zone: string): { day: string; time: string } =>
  wallClockIn(instant, zone);

/** The first instant of `date` in `zone`. */
export function startOfDay(date: string, zone: string): number {
  const day = parseDay(date);
  if (!day) throw new Error(`startOfDay: not a date: ${date}`);
  return zonedWallToEpoch(Date.UTC(day.y, day.m - 1, day.d), zone);
}

/** The last millisecond of `date` in `zone`, which is the day after's first, less one. */
export const endOfDay = (date: string, zone: string): number =>
  startOfDay(addDays(date, 1), zone) - 1;

// ---------------------------------------------------------------- cron

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function fieldValue(term: string, min: number, names?: string[]): number | null {
  if (/^\d+$/.test(term)) return Number(term);
  const i = names?.indexOf(term.toLowerCase().slice(0, 3)) ?? -1;
  return i === -1 ? null : min + i;
}

/** The values one cron field names, or null when it is not a field this reads. */
function cronField(field: string, min: number, max: number, names?: string[]): Set<number> | null {
  const out = new Set<number>();
  for (const term of field.split(',')) {
    const [range, step, ...more] = term.split('/');
    if (more.length > 0 || range === undefined || range === '') return null;
    const by = step === undefined ? 1 : Number(step);
    if (!Number.isInteger(by) || by < 1) return null;
    let lo: number;
    let hi: number;
    if (range === '*') {
      lo = min;
      hi = max;
    } else {
      const [a, b, ...extra] = range.split('-');
      if (extra.length > 0 || a === undefined) return null;
      const from = fieldValue(a, min, names);
      const to = b === undefined ? (step === undefined ? from : max) : fieldValue(b, min, names);
      if (from === null || to === null) return null;
      lo = from;
      hi = to;
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += by) out.add(v);
  }
  return out;
}

export interface CronSets {
  minutes: number[];
  hours: number[];
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  /** Both the day of the month and the weekday were restricted: cron then fires on either. */
  eitherDay: boolean;
}

/** A five-field cron expression as the values each field allows, or null when it cannot be read. */
export function readCron(expression: string): CronSets | null {
  const f = expression.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, ho, dom, mo, dow] = f as [string, string, string, string, string];
  const minutes = cronField(mi, 0, 59);
  const hours = cronField(ho, 0, 23);
  const days = cronField(dom, 1, 31);
  const months = cronField(mo, 1, 12, MONTHS);
  const wd = cronField(dow, 0, 7, WEEKDAYS);
  if (!minutes || !hours || !days || !months || !wd) return null;
  const weekdays = new Set([...wd].map((n) => n % 7));
  return {
    minutes: [...minutes].sort((a, b) => a - b),
    hours: [...hours].sort((a, b) => a - b),
    days,
    months,
    weekdays,
    eitherDay: dom !== '*' && dow !== '*',
  };
}

function dayMatches(sets: CronSets, day: Day): boolean {
  if (!sets.months.has(day.m)) return false;
  const wd = new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay();
  const dom = sets.days.has(day.d);
  const dow = sets.weekdays.has(wd);
  return sets.eitherDay ? dom || dow : dom && dow;
}

/**
 * The first instant after `after` at which `expression` fires in `zone`, or
 * null when it never does within five years (31 April) or cannot be read.
 */
export function nextCronFire(expression: string, zone: string, after: number): number | null {
  const sets = readCron(expression);
  if (!sets) return null;
  const from = wallOf(after, zone);
  let date = from.day;
  for (let n = 0; n < 366 * 5; n += 1, date = addDays(date, 1)) {
    const day = parseDay(date) as Day;
    if (!dayMatches(sets, day)) continue;
    for (const h of sets.hours) {
      for (const min of sets.minutes) {
        const time = `${pad(h)}:${pad(min)}`;
        if (n === 0 && time < from.time) continue;
        const at = wallToInstant(date, time, zone);
        if (at !== null && at > after) return at;
      }
    }
  }
  return null;
}
