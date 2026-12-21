// The recurrence builder's controls read the rule through `parseRecurrenceFields`
// and write it back through `recurrenceFieldsToRule`, so they cannot drift from
// what is saved. A rule outside that narrow shape has no builder view; the
// screen then shows the raw RRULE field instead.

import type { RecurrenceFields } from '@patch/wire';

export const RECURRENCE_WEEKDAYS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'MO', label: 'Mon' },
  { code: 'TU', label: 'Tue' },
  { code: 'WE', label: 'Wed' },
  { code: 'TH', label: 'Thu' },
  { code: 'FR', label: 'Fri' },
  { code: 'SA', label: 'Sat' },
  { code: 'SU', label: 'Sun' },
];

export const RECURRENCE_NTH: ReadonlyArray<{ value: string; label: string }> = [
  { value: '1', label: '1st' },
  { value: '2', label: '2nd' },
  { value: '3', label: '3rd' },
  { value: '4', label: '4th' },
  { value: '-1', label: 'Last' },
];

export const RECURRENCE_MONTHS: ReadonlyArray<{ n: number; label: string }> = [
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
].map((label, i) => ({ n: i + 1, label }));

/** Build the bare RRULE value for the builder's fields (the shape `parseRecurrenceFields` accepts). */
export function recurrenceFieldsToRule(f: RecurrenceFields): string {
  const parts = [`FREQ=${f.freq}`];
  if (f.freq === 'WEEKLY') {
    parts.push(`BYDAY=${f.days.join(',')}`);
  } else {
    parts.push(`BYDAY=${f.days[0] ?? ''}`, `BYSETPOS=${f.setPos ?? 1}`);
    if (f.months !== null && f.months.length > 0) {
      parts.push(`BYMONTH=${[...f.months].sort((a, b) => a - b).join(',')}`);
    }
  }
  parts.push(`BYHOUR=${f.hour}`, `BYMINUTE=${f.minute}`);
  return parts.join(';');
}

/** Frequency change: MONTHLY/YEARLY take exactly one weekday; WEEKLY takes no months. */
export function withRecurrenceFrequency(
  f: RecurrenceFields,
  freq: RecurrenceFields['freq'],
): RecurrenceFields {
  if (freq === 'WEEKLY') {
    return { ...f, freq, setPos: null, months: null };
  }
  return {
    ...f,
    freq,
    days: f.days.slice(0, 1).length > 0 ? f.days.slice(0, 1) : ['SU'],
    setPos: f.setPos ?? 1,
    // A YEARLY rule holds exactly one month: with several, BYSETPOS counts over
    // the whole year's set and the rule fires once a year, not once per month.
    months:
      freq === 'YEARLY'
        ? f.months && f.months.length > 0
          ? f.months.slice(0, 1)
          : [1]
        : f.months && f.months.length > 0
          ? f.months
          : null,
  };
}

/** WEEKLY toggles membership (never empties); MONTHLY/YEARLY replace the single day. */
export function toggleRecurrenceDay(f: RecurrenceFields, code: string): RecurrenceFields {
  if (f.freq !== 'WEEKLY') return { ...f, days: [code] };
  if (!f.days.includes(code)) return { ...f, days: [...f.days, code] };
  if (f.days.length === 1) return f;
  return { ...f, days: f.days.filter((d) => d !== code) };
}

/** MONTHLY toggles membership; YEARLY replaces its single month (see withRecurrenceFrequency). */
export function toggleRecurrenceMonth(f: RecurrenceFields, month: number): RecurrenceFields {
  if (f.freq === 'YEARLY') return { ...f, months: [month] };
  const cur = f.months ?? [];
  if (!cur.includes(month)) return { ...f, months: [...cur, month].sort((a, b) => a - b) };
  const next = cur.filter((m) => m !== month);
  return { ...f, months: next.length > 0 ? next : null };
}

/** `"09:05"` -> hour/minute, or null when not a valid 24h time. */
export function parseTimeHHMM(text: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

export function formatTimeHHMM(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
