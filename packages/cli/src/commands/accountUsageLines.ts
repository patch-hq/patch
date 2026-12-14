// How `patch accounts` says what an account has left: its state, then each
// usage window's utilisation and reset, as last read by a host.

import type { AccountState, AccountUsage, RateLimitWindow } from '@patch/wire';

/** The parts of a shared account row this reads. */
export interface UsageRow {
  state?: AccountState;
  usage?: AccountUsage;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `45m`, `2h 10m`, `3d 4h`. */
function span(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ${Math.round((ms % HOUR) / MINUTE)}m`;
  return `${Math.floor(ms / DAY)}d ${Math.round((ms % DAY) / HOUR)}h`;
}

function windowText(label: string, w: RateLimitWindow, now: number): string {
  const used = w.utilization === undefined ? w.status : `${Math.round(w.utilization * 100)}% used`;
  const reset =
    w.resetsAt === undefined ? '' : `, resets in ${span(Math.max(0, w.resetsAt - now))}`;
  return `${label} ${used}${reset}`;
}

function stateText(state: AccountState, now: number): string {
  switch (state.state) {
    case 'limited':
      return state.until === undefined
        ? 'limited'
        : `limited, clears in ${span(Math.max(0, state.until - now))}`;
    case 'out':
    case 'broken':
      return `${state.state}: ${state.message}`;
    case 'near_limit':
      return 'near limit';
    case 'signed_out':
      return 'signed out';
    case 'ready':
      return 'ready';
  }
}

/** One line for an account, or undefined when the server reported neither state nor usage. */
export function usageLine(row: UsageRow, now: number): string | undefined {
  const { state, usage } = row;
  if (state === undefined && usage === undefined) return undefined;
  const parts: string[] = [];
  if (state !== undefined) parts.push(stateText(state, now));
  if (usage === undefined) {
    parts.push('no usage reading yet');
    return parts.join(' · ');
  }
  if (usage.session) parts.push(windowText('session', usage.session, now));
  if (usage.week) parts.push(windowText('week', usage.week, now));
  // A refused overage with a reason is extra usage switched off, not a figure.
  if (usage.overage && usage.overage.disabledReason === undefined) {
    parts.push(windowText('overage', usage.overage, now));
  }
  if (usage.at !== undefined) parts.push(`read ${span(Math.max(0, now - usage.at))} ago`);
  return parts.join(' · ');
}
