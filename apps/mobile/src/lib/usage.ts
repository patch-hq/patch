// An account's limit figures in words a person reads (spec/10 § Surface in Settings — Usage).
//
// Times are formatted by hand rather than with toLocale*, which is unreliable
// under Hermes; they are always in the phone's own zone.

import { rateLimitWindowsBlocked } from '@patch/wire';
import type { AccountUsage } from '@patch/client';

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
  if (at === undefined || at === 0) return null;
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'read just now';
  if (min < 60) return `read ${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `read ${h} h ago`;
  return `read ${Math.floor(h / 24)} d ago`;
}

/**
 * Every connected account is spent, as of `now` — and the ms-epoch the first
 * of them comes back (undefined when none states a reset).
 *
 * Returns null unless it is certain, the same rule as web's `hostOutage`: no
 * connected account, an account with no reading, or any account still usable
 * all mean "not out". Unknown is not spent.
 */
export function accountsOutage(
  accounts: readonly { connected: boolean; usage?: AccountUsage }[],
  now: number = Date.now(),
): { resetsAt?: number } | null {
  const connected = accounts.filter((a) => a.connected);
  if (connected.length === 0) return null;
  let soonest: number | undefined;
  for (const a of connected) {
    if (!a.usage || !rateLimitWindowsBlocked(a.usage, now)) return null;
    for (const w of [a.usage.session, a.usage.week]) {
      if (w?.resetsAt !== undefined && w.resetsAt > now) {
        soonest = soonest === undefined ? w.resetsAt : Math.min(soonest, w.resetsAt);
      }
    }
  }
  return soonest === undefined ? {} : { resetsAt: soonest };
}
