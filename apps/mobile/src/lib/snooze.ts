// Phone-side snooze formats (spec/04 § Snooze). The sheet's rows and the apply path are in
// `@patch/wire`; Custom is typed as `YYYY-MM-DD HH:mm` (no native date picker, which would
// need a new APK, spec/15 § Row tools).

import { formatWakeAt, isSnoozeUntilComplete } from '@patch/wire';

const DAY = 24 * 60 * 60_000;

/** Parses a typed local `YYYY-MM-DD HH:mm`; throws on malformed or past input (no fallback). */
export function parseCustomSnooze(text: string, now: number = Date.now()): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) throw new Error('snooze: enter a date and time as YYYY-MM-DD HH:mm');
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const at = new Date(y, mo - 1, d, h, mi, 0, 0);
  if (at.getMonth() !== mo - 1 || at.getDate() !== d || h > 23 || mi > 59) {
    throw new Error('snooze: that date or time does not exist');
  }
  if (at.getTime() <= now) throw new Error('snooze: pick a time in the future');
  return at.getTime();
}

/**
 * Wake time sized for a row's right-hand timestamp slot: `14:00` today, `Tue`
 * within the coming week, `30 Sep` beyond — a bare weekday a week out would
 * name today. "done" for a snooze until complete.
 */
export function formatWakeTimeCompact(at: number): string {
  if (isSnoozeUntilComplete(at)) return formatWakeAt(at);
  const d = new Date(at);
  const now = new Date();
  if (now.toDateString() === d.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  if (at - startOfToday.getTime() < 7 * DAY) {
    return d.toLocaleDateString(undefined, { weekday: 'short' });
  }
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/**
 * Humanise the wait until `fireAt`. Coarse-to-fine so the bar reads naturally
 * at any horizon: `3h 4m`, `9m`, `2m 5s`, `45s`. Seconds are shown only under
 * an hour, and a wake whose time has passed but whose turn hasn't landed yet
 * reads `now` rather than a negative or a stale number.
 */
export function formatWakeCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return 'now';
  const totalSec = Math.ceil(msRemaining / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `in ${h}h ${m}m`;
  if (m > 0 && s > 0) return `in ${m}m ${s}s`;
  if (m > 0) return `in ${m}m`;
  return `in ${s}s`;
}
