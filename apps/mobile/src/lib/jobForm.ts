// Small pure pieces of the phone's job form: which problems live under "More options", what the
// closed heading says is set, and the day words and month grid the date sheet draws.

import {
  hasLimits,
  runningMode,
  skipsWhenRunning,
  type JobDraft,
  type Problems,
} from '@patch/client';
import type { FieldKey } from '@patch/client';

/** The fields that sit inside "More options": a problem on one opens it. */
const IN_MORE: ReadonlySet<FieldKey> = new Set<FieldKey>([
  'dates',
  'window',
  'days',
  'hours',
  'queueKey',
  'concurrency',
  'queueing',
  'group',
]);

export const inMoreOptions = (key: FieldKey): boolean => IN_MORE.has(key);

/** The order the fields run down the page: the first problem in it is the one scrolled to. */
export const FIELD_ORDER: readonly FieldKey[] = [
  'name',
  'when',
  'schedule',
  'address',
  'webhook',
  'follows',
  'every',
  'filter',
  'gate',
  'folder',
  'chat',
  'model',
  'command',
  'instructions',
  'dates',
  'window',
  'days',
  'hours',
  'queueing',
  'concurrency',
  'queueKey',
  'group',
  'timeout',
  'loop',
  'goals',
  'form',
];

/** The problems in page order. */
export function orderedProblems(problems: Problems): Array<[FieldKey, string]> {
  return FIELD_ORDER.flatMap((k) => {
    const text = problems[k];
    return text === undefined ? [] : [[k, text] as [FieldKey, string]];
  });
}

/** A short list of what More options holds that is set, for its closed heading. */
export function moreSummary(draft: JobDraft): string {
  const parts: string[] = [];
  if (!draft.oneOff) {
    if (draft.window?.days) parts.push('days');
    if (draft.window && !(draft.window.start === '00:00' && draft.window.end === '23:59')) {
      parts.push('hours');
    }
    if (draft.dates.start !== null || draft.dates.stop !== null) parts.push('dates');
    const mode = runningMode(draft);
    if (mode === 'append') parts.push('same chat');
    else if (mode === 'queue' && !skipsWhenRunning(draft)) parts.push('queue');
  }
  const { action } = draft;
  if (action.type !== 'script') {
    if (action.type !== 'message' && action.startHidden === true) parts.push('hidden');
    if (action.type !== 'message' && action.notifyOnComplete === false) parts.push('silent');
  }
  if (draft.group !== '') parts.push(draft.group);
  if (!draft.enabled) parts.push('off');
  if (parts.length === 0 && hasLimits(draft)) return 'limits';
  const text = parts.join(', ');
  return text === '' ? '' : text.charAt(0).toUpperCase() + text.slice(1);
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
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const monthName = (month: number): string => MONTHS[month - 1] as string;

/** `YYYY-MM-DD` as "Tue 29 December 2026"; '' for no day. */
export function dayLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const weekday = DAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
  return `${weekday} ${d} ${monthName(mo)} ${y}`;
}

export const dayString = (y: number, m: number, d: number): string =>
  `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** The weeks of a month, Monday first: each cell a day number or null for a blank. */
export function monthGrid(year: number, month: number): Array<Array<number | null>> {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const lead = (first + 6) % 7;
  const total = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: Array<number | null> = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: total }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

/** The month before or after (1 to 12 wrapping the year). */
export function stepMonth(
  year: number,
  month: number,
  by: 1 | -1,
): { year: number; month: number } {
  const m = month + by;
  if (m < 1) return { year: year - 1, month: 12 };
  if (m > 12) return { year: year + 1, month: 1 };
  return { year, month: m };
}
