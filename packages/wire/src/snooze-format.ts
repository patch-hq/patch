// Wake-time and Back-state wording for snoozes (spec/04 § Snooze, spec/14 §
// Snooze sheet), shared by the web and Android surfaces so they say the same
// thing. Pure: all times are local to the device formatting them.

import {
  backRecord,
  isSnoozeUntilComplete,
  type SnoozeEndCause,
  type SnoozeOutcome,
  type SnoozeRecord,
} from './snooze.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** `9` → "9am", `17` → "5pm". */
export function hourLabel(hour: number): string {
  return `${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'}`;
}

function clockOf(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * A wake time as the snooze sheet, toast and sidebar show it: `HH:MM` if it is
 * today, `Fri 08:00` within the next 6 days, `Thu 22 Oct` beyond that
 * (spec/14 § Snooze sheet). Always 24-hour, whatever the locale.
 */
export function formatWakeAt(at: number, now: number = Date.now()): string {
  if (isSnoozeUntilComplete(at)) return 'done';
  const d = new Date(at);
  const days = Math.round((startOfDay(d) - startOfDay(new Date(now))) / DAY);
  if (days === 0) return clockOf(d);
  if (days > 0 && days <= 6) return `${DAY_NAMES[d.getDay()]!} ${clockOf(d)}`;
  return `${DAY_NAMES[d.getDay()]!} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]!}`;
}

/** A moment of a past snooze for the transcript divider: a weekday goes before a time not on `ref`'s day. */
export function formatSnoozeMoment(at: number, ref: number): string {
  const d = new Date(at);
  const sameDay = startOfDay(d) === startOfDay(new Date(ref));
  return sameDay ? clockOf(d) : `${DAY_NAMES[d.getDay()]!} ${clockOf(d)}`;
}

function clock(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export type OutcomeTone = 'ok' | 'ask' | 'error' | 'running';

/**
 * What the chat did while snoozed, as the second line of a returned row:
 * "finished 03:52", "waiting on you since 21:14", "error at 23:05",
 * "still running". `none` has no line. `at` formats a moment (default HH:MM).
 */
export function outcomeLine(
  outcome: SnoozeOutcome,
  at: (ms: number) => string = clock,
): { text: string; tone: OutcomeTone } | null {
  const when = outcome.at === undefined ? '' : at(outcome.at);
  switch (outcome.kind) {
    case 'finished':
      return { text: `finished ${when}`, tone: 'ok' };
    case 'waiting':
      return { text: `waiting on you since ${when}`, tone: 'ask' };
    case 'errored':
      return { text: `error at ${when}`, tone: 'error' };
    case 'running':
      return { text: 'still running', tone: 'running' };
    case 'none':
      return null;
  }
}

/** A snoozed chat sits in the Snoozed section unless it needs the user, which shows it in the active list. */
export function inSnoozedSection(
  row: { snoozedUntil: number | null; snoozeShown?: boolean | undefined },
  now: number = Date.now(),
): boolean {
  return row.snoozedUntil !== null && row.snoozedUntil > now && !row.snoozeShown;
}

/** The quiet line on a snoozed chat that needs you: "snoozed until done", "snoozed until Thu 11:00". */
export function snoozeStateLine(until: number, now: number = Date.now()): string {
  return `snoozed until ${formatWakeAt(until, now)}`;
}

/** Which of a snooze's two transcript lines: where it began, or where the chat came back from it. */
export type SnoozePart = 'start' | 'return';

const END_CAUSE_TEXT: Record<SnoozeEndCause, string> = {
  user: 'unsnoozed',
  time: 'time ran out',
  done: 'work finished',
  attention: 'needed you',
};

/** A wake time seen from when the snooze began: a clock time that day, a weekday within 6 days, else the date. */
function formatWakeFrom(at: number, from: number): string {
  const d = new Date(at);
  const days = Math.round((startOfDay(d) - startOfDay(new Date(from))) / DAY);
  if (days <= 0) return clockOf(d);
  if (days <= 6) return `${DAY_NAMES[d.getDay()]!} ${clockOf(d)}`;
  return `${DAY_NAMES[d.getDay()]!} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]!} ${clockOf(d)}`;
}

/**
 * The two permanent lines a snooze leaves in the transcript. The first, where it began:
 * "Snoozed until Mon 14 Dec 09:00". The second, where the chat came back, once it has:
 * "Returned from snooze 08:00 · time ran out · finished 03:52". `null` where there is
 * nothing to say: no return line while it lasts, or for a record that kept no place for one.
 */
export function snoozeDividerText(record: SnoozeRecord, part: SnoozePart): string | null {
  // A "snooze" that began and ended in the same minute with an error is not a
  // snooze: the turn failed and was retried. One line says that instead.
  const retried =
    record.endedAt !== null &&
    record.outcome.kind === 'errored' &&
    clock(record.startedAt) === clock(record.endedAt);
  if (retried) {
    if (part === 'return') return null;
    const failedAt = record.outcome.at === undefined ? record.endedAt! : record.outcome.at;
    return `Turn failed at ${clock(failedAt)} and was retried`;
  }
  if (part === 'start') {
    return isSnoozeUntilComplete(record.until)
      ? 'Snoozed until done'
      : `Snoozed until ${formatWakeFrom(record.until, record.startedAt)}`;
  }
  if (record.endedAt === null || record.endSeq === undefined) return null;
  const parts = [`Returned from snooze ${formatWakeFrom(record.endedAt, record.startedAt)}`];
  if (record.endCause !== undefined) parts.push(END_CAUSE_TEXT[record.endCause]);
  const outcome = outcomeLine(record.outcome, (ms) => formatWakeFrom(ms, record.endedAt!));
  if (outcome) parts.push(outcome.text);
  return parts.join(' · ');
}

/** The returned-row state of a chat — its record and the line it shows — or `null` when it is not showing Back. */
export function rowBack(row: { snoozeRecords?: readonly SnoozeRecord[] | undefined }): {
  record: SnoozeRecord;
  line: { text: string; tone: OutcomeTone } | null;
} | null {
  const record = backRecord(row.snoozeRecords);
  if (!record) return null;
  return { record, line: outcomeLine(record.outcome) };
}
