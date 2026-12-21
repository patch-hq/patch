// An account's limit figures in words a person reads (spec/10 § Surface in Settings — Usage).
//
// Times are formatted by hand rather than with toLocale*, which is unreliable
// under Hermes; they are always in the phone's own zone.

import { formatAgo } from '@patch/client';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number): string => String(n).padStart(2, '0');

/** A reset instant in the phone's zone — `10:40`, or `Tue 3 Nov 15:00` when not today. */
export function formatReset(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (new Date(now).toDateString() === d.toDateString()) return time;
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${time}`;
}

/** `read 2 min ago` — so a stale figure cannot pass for a live one. */
export function formatReadAt(at: number | undefined, now: number = Date.now()): string | null {
  const ago = formatAgo(at, now);
  return ago === null ? null : `read ${ago}`;
}
