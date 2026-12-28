// "Active time": the days, the hours, the first day and the last day a job may
// run in. On the wire that is `window` (days and hours) and the date range the
// editor lifts out of the filter. A window zone unlike the account's is kept as
// it is; only a window the form makes new takes the account's.

import type { RunWindow } from '@patch/wire/jobs';
import type { JobDraft } from './draft.js';
import { endOfDay, startOfDay, wallOf, zoneOrUtc } from './time.js';

export interface ActiveTime {
  days: 'every' | 'some';
  /** ISO weekdays, 1 = Monday to 7 = Sunday. Only meaningful for `some`. */
  weekdays: number[];
  hours: 'all' | 'between';
  /** `HH:MM`; for `all` day they read 00:00 and 23:59. */
  start: string;
  end: string;
  /** `YYYY-MM-DD` in the window's zone, or '' for no limit. */
  firstDay: string;
  lastDay: string;
  /** The zone these are read in. */
  zone: string;
}

const ALL_DAY = { start: '00:00', end: '23:59' };
export const WEEKDAYS: ReadonlyArray<{ id: number; short: string; long: string }> = [
  { id: 1, short: 'Mon', long: 'Monday' },
  { id: 2, short: 'Tue', long: 'Tuesday' },
  { id: 3, short: 'Wed', long: 'Wednesday' },
  { id: 4, short: 'Thu', long: 'Thursday' },
  { id: 5, short: 'Fri', long: 'Friday' },
  { id: 6, short: 'Sat', long: 'Saturday' },
  { id: 7, short: 'Sun', long: 'Sunday' },
];

/** The zone the dates and hours are read in: the window's own, else the schedule's, else the account's. */
export function activeZone(draft: JobDraft, accountZone: string): string {
  if (draft.window) return draft.window.timezone;
  const t = draft.trigger;
  if (t.type === 'cron' || t.type === 'recurrence') return zoneOrUtc(t.timezone ?? undefined);
  return zoneOrUtc(accountZone);
}

const isAllDay = (w: RunWindow): boolean => w.start === ALL_DAY.start && w.end === ALL_DAY.end;

export function activeTime(draft: JobDraft, accountZone: string): ActiveTime {
  const zone = activeZone(draft, accountZone);
  const w = draft.window;
  const remembered = draft.form;
  const day = (instant: string | null): string => {
    if (instant === null) return '';
    const ms = Date.parse(instant);
    return Number.isNaN(ms) ? '' : wallOf(ms, zone).day;
  };
  return {
    days: w?.days ? 'some' : 'every',
    weekdays: w?.days
      ? [...w.days].sort((a, b) => a - b)
      : (remembered.weekdays ?? [1, 2, 3, 4, 5]),
    hours: w && !isAllDay(w) ? 'between' : 'all',
    start: w && !isAllDay(w) ? w.start : (remembered.hours?.start ?? '09:00'),
    end: w && !isAllDay(w) ? w.end : (remembered.hours?.end ?? '17:00'),
    firstDay: day(draft.dates.start),
    lastDay: day(draft.dates.stop),
    zone,
  };
}

/** Rebuild the window from the form's four answers; null when they say "every day, all day". */
function windowOf(
  draft: JobDraft,
  zone: string,
  days: 'every' | 'some',
  weekdays: number[],
  hours: 'all' | 'between',
  start: string,
  end: string,
): RunWindow | null {
  if (days === 'every' && hours === 'all') return null;
  const base = draft.window;
  const next: RunWindow = {
    start: hours === 'all' ? ALL_DAY.start : start,
    end: hours === 'all' ? ALL_DAY.end : end,
    timezone: base?.timezone ?? zone,
  };
  if (days === 'some') next.days = [...weekdays].sort((a, b) => a - b);
  return next;
}

function withActive(draft: JobDraft, accountZone: string, change: Partial<ActiveTime>): JobDraft {
  const cur = activeTime(draft, accountZone);
  const a = { ...cur, ...change };
  const window = windowOf(draft, cur.zone, a.days, a.weekdays, a.hours, a.start, a.end);
  const form = {
    ...draft.form,
    weekdays: a.weekdays,
    hours: { start: a.start, end: a.end },
  };
  return { ...draft, window, form };
}

/** "Every day" or "Some days". Choosing some days with none chosen yet starts on Monday to Friday. */
export function setDays(draft: JobDraft, days: 'every' | 'some', accountZone: string): JobDraft {
  return withActive(draft, accountZone, { days });
}

/** Tick or untick one weekday. The last one cannot be unticked: a window has to name a day, and "none" is not a choice. */
export function toggleWeekday(draft: JobDraft, weekday: number, accountZone: string): JobDraft {
  const cur = activeTime(draft, accountZone);
  const has = cur.weekdays.includes(weekday);
  if (has && cur.weekdays.length === 1) return draft;
  const weekdays = has ? cur.weekdays.filter((d) => d !== weekday) : [...cur.weekdays, weekday];
  return withActive(draft, accountZone, { days: 'some', weekdays });
}

/** "All day" or "Between". */
export function setHours(draft: JobDraft, hours: 'all' | 'between', accountZone: string): JobDraft {
  return withActive(draft, accountZone, { hours });
}

/** Set the hours between which the job may start; `HH:MM`. */
export function setHoursBetween(
  draft: JobDraft,
  start: string,
  end: string,
  accountZone: string,
): JobDraft {
  return withActive(draft, accountZone, { hours: 'between', start, end });
}

/**
 * The first day: the start of that day in the zone the dates are read in. ''
 * clears it. A date typed that is not a day is refused (it throws), because the
 * date input never offers one.
 */
export function setFirstDay(draft: JobDraft, date: string, accountZone: string): JobDraft {
  const zone = activeZone(draft, accountZone);
  const start = date === '' ? null : new Date(startOfDay(date, zone)).toISOString();
  return { ...draft, dates: { ...draft.dates, start } };
}

/** The last day: through the end of that day. '' clears it. */
export function setLastDay(draft: JobDraft, date: string, accountZone: string): JobDraft {
  const zone = activeZone(draft, accountZone);
  const stop = date === '' ? null : new Date(endOfDay(date, zone)).toISOString();
  return { ...draft, dates: { ...draft.dates, stop } };
}

/** Is any of the active-time limits set? (Decides whether the summary line has anything to say.) */
export function hasLimits(draft: JobDraft): boolean {
  return draft.window !== null || draft.dates.start !== null || draft.dates.stop !== null;
}
