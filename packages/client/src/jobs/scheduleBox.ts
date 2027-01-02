// The schedule box and the line under it. The box takes words ("every weekday
// at 9am") or a cron expression ("0 8 24 9 *"); the line says the limits in
// words, when the job next runs, and the zone only when it is not the account's.

import { cronZoneLabel, describeCron } from '@patch/wire';
import { inRunWindow, type Job, type JobTrigger, type RunWindow } from '@patch/wire/jobs';
import { parseSchedule, recurrenceWords } from './schedule.js';
import { WEEKDAYS, activeTime, hasLimits } from './activeTime.js';
import { deepEqual } from '../lib/deepEqual.js';
import { draftFromJob, type JobDraft } from './draft.js';
import { nowOf, onceTime, shapeOf, type FormContext } from './form.js';
import {
  addDays,
  isoWeekday,
  nextCronFire,
  startOfDay,
  wallOf,
  wallToInstant,
  zoneOrUtc,
} from './time.js';

type Scheduled = Extract<JobTrigger, { type: 'cron' | 'recurrence' }>;

const isScheduled = (t: JobTrigger): t is Scheduled => t.type === 'cron' || t.type === 'recurrence';

/** The zone the schedule fires in. */
export function scheduleZone(trigger: Scheduled): string {
  return zoneOrUtc(trigger.timezone ?? undefined);
}

/** What the box shows: what was typed, or the stored schedule in words. */
export function scheduleBoxText(draft: JobDraft): string {
  const { trigger } = draft;
  if (!isScheduled(trigger)) return '';
  if (draft.schedule.text !== '') return draft.schedule.text === ' ' ? '' : draft.schedule.text;
  return trigger.type === 'cron'
    ? describeCron(trigger.expression)
    : recurrenceWords(trigger.rrule);
}

/** The cron expression or RRULE behind the box, for the raw view. */
export function scheduleRaw(draft: JobDraft): string {
  const { trigger } = draft;
  if (trigger.type === 'cron') return trigger.expression;
  if (trigger.type === 'recurrence') return trigger.rrule;
  return '';
}

/**
 * Type into the box. A phrase or expression that reads becomes the trigger; one
 * that does not leaves the trigger as it was and counts as a problem until it
 * is fixed (`validateDraft` reports it on `schedule`). A cleared box is stored
 * as one space, so it is not mistaken for an untouched one.
 */
export function setScheduleText(draft: JobDraft, text: string): JobDraft {
  const { trigger } = draft;
  if (!isScheduled(trigger)) throw new Error('setScheduleText: the job has no schedule');
  const parsed = parseSchedule(text, scheduleZone(trigger));
  return { ...draft, schedule: { text: text === '' ? ' ' : text }, trigger: parsed ?? trigger };
}

/** Type an RRULE or cron expression in the raw view. */
export function setScheduleRaw(draft: JobDraft, raw: string): JobDraft {
  const { trigger } = draft;
  if (!isScheduled(trigger)) throw new Error('setScheduleRaw: the job has no schedule');
  return {
    ...draft,
    schedule: { text: '' },
    trigger: trigger.type === 'cron' ? { ...trigger, expression: raw } : { ...trigger, rrule: raw },
  };
}

/** Move the schedule to another zone. UTC is stored as no zone on a cron, as the wire reads it. */
export function setScheduleZone(draft: JobDraft, zone: string): JobDraft {
  const { trigger } = draft;
  if (!isScheduled(trigger)) throw new Error('setScheduleZone: the job has no schedule');
  const { timezone: _drop, ...rest } = trigger;
  const next = trigger.type === 'cron' && zone === 'UTC' ? rest : { ...rest, timezone: zone };
  return { ...draft, trigger: next as Scheduled };
}

// ------------------------------------------------------------ words

const joinAnd = (parts: string[]): string =>
  parts.length <= 1
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** "Monday to Friday", "Monday, Wednesday and Friday", "Saturday and Sunday". */
export function weekdayWords(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const name = (d: number): string => WEEKDAYS.find((w) => w.id === d)?.long ?? '';
  if (sorted.length === 7) return 'Every day';
  // A run of three or more in a row reads as "X to Y".
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && (sorted[j + 1] as number) === (sorted[j] as number) + 1) j += 1;
    if (j - i >= 2) parts.push(`${name(sorted[i] as number)} to ${name(sorted[j] as number)}`);
    else for (let k = i; k <= j; k += 1) parts.push(name(sorted[k] as number));
    i = j + 1;
  }
  return joinAnd(parts);
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Is `date` within about eleven months of `now` on the calendar of `zone`? Then it needs no year to be placed. */
function isNear(date: string, now: number, zone: string): boolean {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = wallOf(now, zone).day.split('-').map(Number) as [number, number, number];
  const months = (y - ty) * 12 + (m - tm) - (d < td ? 1 : 0);
  return months >= -11 && months <= 11;
}

/** "4 January", with the year when the day is not near. */
function dayWords(date: string, now: number, zone: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]}${isNear(date, now, zone) ? '' : ` ${y}`}`;
}

export interface ScheduleSummary {
  /** "Monday to Friday, 09:00 to 17:00, from 4 January to 31 March"; null when nothing limits the job. */
  limits: string | null;
  /** "today at 13:10", "Mon 4 January at 09:00"; null when it has no next run to say. */
  next: string | null;
  /** The zone, only when the job's differs from the account's. */
  zone: string | null;
  /** The lines as the form shows them, in order: limits, then "Next …", then the zone. */
  lines: string[];
}

export function limitsText(draft: JobDraft, ctx: FormContext): string | null {
  if (!hasLimits(draft)) return null;
  const a = activeTime(draft, ctx.zone);
  const now = nowOf(ctx);
  const parts: string[] = [];
  if (a.days === 'some') parts.push(weekdayWords(a.weekdays));
  if (a.hours === 'between') parts.push(`${a.start} to ${a.end}`);
  if (a.firstDay && a.lastDay) {
    parts.push(`from ${dayWords(a.firstDay, now, a.zone)} to ${dayWords(a.lastDay, now, a.zone)}`);
  } else if (a.firstDay) parts.push(`from ${dayWords(a.firstDay, now, a.zone)}`);
  else if (a.lastDay) parts.push(`until ${dayWords(a.lastDay, now, a.zone)}`);
  return parts.length > 0 ? parts.join(', ') : null;
}

/** The next time the job would run, from its schedule and its active time. Null when it cannot say. */
export function nextRun(draft: JobDraft, ctx: FormContext): number | null {
  const now = nowOf(ctx);
  const { trigger } = draft;
  if (shapeOf(draft) === 'once-time') {
    const at = onceTime(draft, ctx);
    return at ? wallToInstant(at.date, at.time, onceZoneOf(trigger)) : null;
  }
  if (trigger.type === 'recurrence') {
    // Only the server can place a recurrence; its answer is good while the schedule is as it stored it.
    const stored = (draft.base as { nextFireAt?: number | null } | null)?.nextFireAt;
    const unchanged =
      deepEqual(trigger, draft.base?.trigger) &&
      deepEqual(draft.window, draft.base?.window ?? null) &&
      deepEqual(draft.dates, draftFromJob(draft.base as Job).dates);
    return unchanged && typeof stored === 'number' && stored > now ? stored : null;
  }
  if (trigger.type !== 'cron') return null;
  const zone = scheduleZone(trigger);
  const start = draft.dates.start === null ? null : Date.parse(draft.dates.start);
  const stop = draft.dates.stop === null ? null : Date.parse(draft.dates.stop);
  let after = start !== null && start > now ? start - 1 : now;
  // Fires that fall outside the active time are skipped by the server, so they are not "next": look
  // again from when it next opens. A schedule that has not met it in 400 openings never will, or so
  // rarely that no date is worth showing.
  for (let i = 0; i < 400; i += 1) {
    const at = nextCronFire(trigger.expression, zone, after);
    if (at === null) return null;
    if (stop !== null && at > stop) return null;
    if (!draft.window || inRunWindow(draft.window, at)) return at;
    after = Math.max(at, nextOpening(draft.window, at) - 1);
  }
  return null;
}

/** When a window that is shut at `at` next opens. */
function nextOpening(window: RunWindow, at: number): number {
  let day = wallOf(at, window.timezone).day;
  for (let i = 0; i <= 7; i += 1, day = addDays(day, 1)) {
    if (window.days && !window.days.includes(isoWeekday(day))) continue;
    // A start in the hour the clocks skip has no instant: look from the start of that day.
    const opens =
      wallToInstant(day, window.start, window.timezone) ?? startOfDay(day, window.timezone);
    if (opens > at) return opens;
  }
  return at;
}

const onceZoneOf = (t: JobTrigger): string => (t.type === 'cron' ? zoneOrUtc(t.timezone) : 'UTC');

/** "today at 13:10", "tomorrow at 09:00", "Mon 4 January at 09:00": `at` read on the wall clock of `zone`. */
export function whenWords(at: number, now: number, zone: string): string {
  const day = wallOf(at, zone);
  const today = wallOf(now, zone).day;
  if (day.day === today) return `today at ${day.time}`;
  if (day.day === addDays(today, 1)) return `tomorrow at ${day.time}`;
  const [y, m, d] = day.day.split('-').map(Number) as [number, number, number];
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][
    new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  ];
  return `${weekday} ${d} ${MONTHS[m - 1]}${isNear(day.day, now, zone) ? '' : ` ${y}`} at ${day.time}`;
}

/** The line under the schedule box. */
export function scheduleSummary(draft: JobDraft, ctx: FormContext): ScheduleSummary {
  const limits = limitsText(draft, ctx);
  const at = nextRun(draft, ctx);
  const { trigger } = draft;
  const zoneName = isScheduled(trigger) ? scheduleZone(trigger) : activeTime(draft, ctx.zone).zone;
  const zone = cronZoneLabel(zoneName, zoneOrUtc(ctx.zone));
  const next = at === null ? null : whenWords(at, nowOf(ctx), zoneName);
  const lines = [
    ...(limits ? [limits] : []),
    ...(next ? [`Next ${next}`] : []),
    ...(zone ? [zone] : []),
  ];
  return { limits, next, zone, lines };
}
