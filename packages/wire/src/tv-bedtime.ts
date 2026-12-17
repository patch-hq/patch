// The TV's bedtime (spec/16 § TV). One window each night, in the account's
// time zone: from `start` to `end` the next morning (or the same day when end
// is later than start). The server and the TV app both apply it, so the maths
// lives here.

import { wallClockIn } from './account-timezone.js';

export interface Bedtime {
  /** `HH:MM`, the account's zone. */
  start: string;
  /** `HH:MM`. */
  end: string;
}

export const DEFAULT_BEDTIME_START = '22:00';
export const DEFAULT_BEDTIME_END = '07:00';

export interface BedtimeState {
  /** True from the start time until the end time. */
  active: boolean;
  /** The calendar day the current (or next) bedtime starts on: a night is named for the evening it began. */
  night: string;
}

const previousDay = (day: string): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** Whether `at` falls in bedtime, and which night it belongs to. */
export function bedtimeState(at: number, tz: string, bedtime: Bedtime): BedtimeState {
  const { day, time } = wallClockIn(at, tz);
  const { start, end } = bedtime;
  if (start === end) throw new Error('Bedtime start and end are the same time.');
  if (start < end) {
    return { active: time >= start && time < end, night: day };
  }
  if (time >= start) return { active: true, night: day };
  if (time < end) return { active: true, night: previousDay(day) };
  return { active: false, night: day };
}
