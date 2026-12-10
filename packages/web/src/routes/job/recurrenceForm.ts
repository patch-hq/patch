import type { FormState } from './jobForm.js';

/** Weekday codes in display order, per spec/08 § Recurrence's RRULE fields. */
export const RECURRENCE_WEEKDAYS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'MO', label: 'Mon' },
  { code: 'TU', label: 'Tue' },
  { code: 'WE', label: 'Wed' },
  { code: 'TH', label: 'Thu' },
  { code: 'FR', label: 'Fri' },
  { code: 'SA', label: 'Sat' },
  { code: 'SU', label: 'Sun' },
];

export const RECURRENCE_NTH_OPTIONS: ReadonlyArray<{
  value: FormState['recurrenceNth'];
  label: string;
}> = [
  { value: '1', label: '1st' },
  { value: '2', label: '2nd' },
  { value: '3', label: '3rd' },
  { value: '4', label: '4th' },
  { value: '-1', label: 'Last' },
];

export const RECURRENCE_MONTHS: ReadonlyArray<{ n: number; label: string }> = [
  { n: 1, label: 'Jan' },
  { n: 2, label: 'Feb' },
  { n: 3, label: 'Mar' },
  { n: 4, label: 'Apr' },
  { n: 5, label: 'May' },
  { n: 6, label: 'Jun' },
  { n: 7, label: 'Jul' },
  { n: 8, label: 'Aug' },
  { n: 9, label: 'Sep' },
  { n: 10, label: 'Oct' },
  { n: 11, label: 'Nov' },
  { n: 12, label: 'Dec' },
];

/** `"09:05"` -> `{ hour: 9, minute: 5 }`. Malformed input reads as midnight. */
export function parseHHMM(hhmm: string): { hour: number; minute: number } {
  const [h, m] = hhmm.split(':').map((n) => Number(n));
  return {
    hour: Number.isFinite(h) && h !== undefined ? h : 0,
    minute: Number.isFinite(m) && m !== undefined ? m : 0,
  };
}

/**
 * Build the bare RRULE value string the structured builder's fields
 * describe. Always produces exactly the shape `parseRecurrenceFields`
 * (`@patch/wire`) accepts and `describeRecurrence` confidently phrases —
 * WEEKLY carries no BYSETPOS/BYMONTH (a weekly rule restricted to some
 * months has no clean short phrase, spec/08 § Recurrence); MONTHLY/YEARLY
 * carry exactly one weekday plus BYSETPOS. An empty weekday selection
 * produces a deliberately unparseable `BYDAY=` — the caller's own save-time
 * validation refuses that rather than the RRULE silently mis-describing.
 */
export function buildRecurrenceRule(form: FormState): string {
  const { hour, minute } = parseHHMM(form.recurrenceTimeHHMM);
  const parts = [`FREQ=${form.recurrenceFrequency}`];
  if (form.recurrenceFrequency === 'WEEKLY') {
    parts.push(`BYDAY=${form.recurrenceWeekdays.join(',')}`);
  } else {
    parts.push(`BYDAY=${form.recurrenceWeekdays[0] ?? ''}`);
    parts.push(`BYSETPOS=${form.recurrenceNth}`);
    if (form.recurrenceMonths.length > 0) {
      parts.push(`BYMONTH=${[...form.recurrenceMonths].sort((a, b) => a - b).join(',')}`);
    }
  }
  parts.push(`BYHOUR=${hour}`);
  parts.push(`BYMINUTE=${minute}`);
  return parts.join(';');
}

/**
 * Apply a structured-control change and recompute `recurrenceRule` from it —
 * the one function every structured builder control's `onChange` goes
 * through, so `recurrenceRule` (the field that's actually submitted) can
 * never drift from what the controls show.
 */
export function withRecurrenceRule(form: FormState, patch: Partial<FormState>): FormState {
  const merged = { ...form, ...patch };
  return { ...merged, recurrenceRule: buildRecurrenceRule(merged) };
}

/**
 * Frequency change resets what the OTHER structured fields can validly hold:
 * MONTHLY/YEARLY need exactly one weekday (WEEKLY's multi-select collapses
 * to its first choice), and WEEKLY can carry no month restriction at all
 * (`parseRecurrenceFields` refuses one — spec/08 § Recurrence).
 */
export function setRecurrenceFrequency(
  form: FormState,
  freq: FormState['recurrenceFrequency'],
): FormState {
  const days = freq === 'WEEKLY' ? form.recurrenceWeekdays : form.recurrenceWeekdays.slice(0, 1);
  // YEARLY holds exactly one month: with several, BYSETPOS counts over the
  // whole year's set and the rule fires once a year, not once in each month.
  const months =
    freq === 'WEEKLY'
      ? []
      : freq === 'YEARLY'
        ? form.recurrenceMonths.slice(0, 1)
        : form.recurrenceMonths;
  return withRecurrenceRule(form, {
    recurrenceFrequency: freq,
    recurrenceWeekdays: days.length > 0 ? days : ['SU'],
    recurrenceMonths: months,
  });
}

/** WEEKLY toggles membership; MONTHLY/YEARLY replace the single selection (nth-weekday needs exactly one day). */
export function toggleRecurrenceWeekday(form: FormState, code: string): FormState {
  if (form.recurrenceFrequency !== 'WEEKLY') {
    return withRecurrenceRule(form, { recurrenceWeekdays: [code] });
  }
  const has = form.recurrenceWeekdays.includes(code);
  const next = has
    ? form.recurrenceWeekdays.filter((d) => d !== code)
    : [...form.recurrenceWeekdays, code];
  return withRecurrenceRule(form, { recurrenceWeekdays: next });
}

/** MONTHLY toggles membership; YEARLY replaces the single selection (see setRecurrenceFrequency). */
export function toggleRecurrenceMonth(form: FormState, month: number): FormState {
  if (form.recurrenceFrequency === 'YEARLY') {
    return withRecurrenceRule(form, { recurrenceMonths: [month] });
  }
  const has = form.recurrenceMonths.includes(month);
  const next = has
    ? form.recurrenceMonths.filter((m) => m !== month)
    : [...form.recurrenceMonths, month].sort((a, b) => a - b);
  return withRecurrenceRule(form, { recurrenceMonths: next });
}
