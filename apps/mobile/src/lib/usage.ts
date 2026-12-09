// An account's limit figures in words a person reads — the phone's copy of
// packages/web/src/lib/usage.ts, so Settings → Credit sources says the same
// thing on both surfaces (spec/10 § Surface in Settings — Usage).
//
// Times are formatted by hand rather than with toLocale*, which is unreliable
// under Hermes; they are always in the phone's own zone.

import { rateLimitWindowsBlocked, type RateLimitWindow } from '@patch/wire';

export type UsageScope = 'session' | 'week' | 'overage';

export interface AccountUsage {
  session?: RateLimitWindow;
  week?: RateLimitWindow;
  overage?: RateLimitWindow;
  /** ms-epoch when the reading was taken. */
  at?: number;
}

/** What each pool is called — the same words web uses. */
export const SCOPE_LABEL: Record<UsageScope, string> = {
  session: '5-hour',
  week: 'Weekly',
  overage: 'Extra usage',
};

export const SCOPE_ORDER: UsageScope[] = ['session', 'week', 'overage'];
/** Where the Claude extra-usage add-on is turned on and managed. */
export const EXTRA_USAGE_URL = 'https://claude.ai/settings/usage';

/** Anthropic's reason code for an account that never bought the add-on. */
export const OVERAGE_DISABLED_REASON = 'org_level_disabled_until';
/** Anthropic's reason code when organisation policy prevents the add-on. */
export const OVERAGE_ORG_DISABLED_REASON = 'org_level_disabled';

/** Extra usage being off, in the one sentence patch uses for it everywhere. */
export const EXTRA_USAGE_OFF_TEXT = 'extra usage is not enabled — nothing has been overspent';

/** `100%`, or `—` when Anthropic reported a status but no figure. */
export function formatUtilization(win: RateLimitWindow | undefined): string {
  if (!win || win.utilization === undefined) return '—';
  return `${Math.round(win.utilization * 100)}%`;
}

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

/** A turn's move to another account, with when the spent one comes back. */
export function accountSwitchLine(sw: { from: string; to: string; until?: number }): string {
  const back = sw.until !== undefined ? ` until ${formatReset(sw.until)}` : ' of credit';
  return `Switched from ${sw.from} to ${sw.to} — ${sw.from} is out${back}`;
}

/** How long until an instant, coarsely — `in 28 min`, `in 3 h`, `now`. */
export function formatUntil(at: number, now: number = Date.now()): string {
  const ms = at - now;
  if (ms <= 0) return 'now';
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `in ${min} min`;
  const hours = ms / 3_600_000;
  if (hours < 48) return `in ${Math.round(hours)} h`;
  return `in ${Math.round(hours / 24)} d`;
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

/** Anthropic's reason code in words; an unrecognised code is shown raw. */
export function describeDisabledReason(reason: string): string {
  if (reason === OVERAGE_DISABLED_REASON) return EXTRA_USAGE_OFF_TEXT;
  if (reason === OVERAGE_ORG_DISABLED_REASON) return 'disabled by organisation';
  return reason;
}

/**
 * A stored turn failure, for a person: drops the host's "This turn failed: "
 * replay prefix and restates a usage limit's UTC ISO reset in the device's own
 * zone (same rule as the web surface).
 */
export function presentFailure(content: string, now: number = Date.now()): string {
  const body = content.replace(/^This turn failed:\s*/, '');
  if (!body.startsWith('Usage limit reached')) return body;
  return body.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/g, (iso) => {
    const at = Date.parse(iso);
    return Number.isNaN(at) ? iso : formatReset(at, now);
  });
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
