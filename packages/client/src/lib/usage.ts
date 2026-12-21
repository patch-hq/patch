import { refusingRateLimitScope, type ChatContextUsage, type RateLimitWindow } from '@patch/wire';

export type UsageScope = 'session' | 'week' | 'overage';

export interface AccountUsage {
  session?: RateLimitWindow;
  week?: RateLimitWindow;
  overage?: RateLimitWindow;
  /** ms-epoch when the reading was taken. */
  at?: number;
}

/** What each pool is, in words a person uses rather than a header name. */
export const SCOPE_LABEL: Record<UsageScope, string> = {
  session: '5-hour',
  week: 'Weekly',
  overage: 'Extra usage',
};

export const SCOPE_ORDER: UsageScope[] = ['session', 'week', 'overage'];

/** `100%`, or `—` when Anthropic reported a status but no figure. */
export function formatUtilization(win: RateLimitWindow | undefined): string {
  if (!win || win.utilization === undefined) return '—';
  return `${Math.round(win.utilization * 100)}%`;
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

/** `850`, `46k`, `1.2M` — a token count at a glance. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (Math.round(n / 1000) < 1000) return `${Math.round(n / 1000)}k`;
  const m = n / 1_000_000;
  return `${m < 10 ? m.toFixed(1).replace(/\.0$/, '') : Math.round(m)}M`;
}

/**
 * A chat's context reading as the ring and the popover draw it.
 *
 * Null until the host has measured the chat — and also while it has a used
 * figure but no window: a fraction of an unknown whole is not a figure, and a
 * ring drawn against a guessed window would read as fact.
 */
export function summariseContext(ctx: ChatContextUsage | null | undefined): {
  fraction: number;
  percent: string;
  tokens: string;
  level: 'ok' | 'warn' | 'blocked' | 'unknown';
} | null {
  if (!ctx) return null;
  // Tokens measured but the window not yet named (it arrives with a turn's
  // result): say so rather than drawing nothing, or a full-looking ring.
  if (ctx.windowTokens === undefined) {
    return {
      fraction: 0,
      percent: '?',
      tokens: `${formatTokens(ctx.usedTokens)} / ?`,
      level: 'unknown',
    };
  }
  const fraction = Math.min(1, ctx.usedTokens / ctx.windowTokens);
  return {
    fraction,
    percent: `${Math.round(fraction * 100)}%`,
    tokens: `${formatTokens(ctx.usedTokens)} / ${formatTokens(ctx.windowTokens)}`,
    level: fraction >= 0.9 ? 'blocked' : fraction >= 0.7 ? 'warn' : 'ok',
  };
}

/**
 * The pool that RAN OUT, if one has.
 *
 * Only the session and the week are candidates. Overage is the overflow that
 * covers for those two, not something a person spends, so a rejected overage
 * on its own does not stop any work — it only means there is nothing to spill
 * into when one of the others empties. Blaming it produced the headline that
 * started this: "Extra usage limit on Default", which names a limit nobody
 * reached and suggests no action.
 */
export function blockingScope(
  usage: AccountUsage | undefined,
  now: number = Date.now(),
): UsageScope | undefined {
  return refusingRateLimitScope(usage, now);
}

/** True when any pool is refusing work. */
export function isBlocked(usage: AccountUsage | undefined, now: number = Date.now()): boolean {
  return blockingScope(usage, now) !== undefined;
}

/**
 * Every account is spent, or nothing is wrong enough to say so.
 *
 * The per-chat bubble speaks for ONE parked turn. This is the other question,
 * and it has a different answer: is there any credit left on this host AT
 * ALL? When there is not, every chat on it is stuck — including the ones nobody
 * is looking at, and the jobs that will fire into it — and that is worth
 * interrupting for in a way a single parked turn is not.
 *
 * Returns null unless it is CERTAIN, and certainty needs a reading per account.
 * The three ways to be uncertain are all treated as "say nothing":
 *
 *   NO CONNECTED ACCOUNT      — that is the disconnected banner's business, and
 *                               two warnings about the same host is noise.
 *   AN ACCOUNT WITH NO READING — unknown is not spent. At boot, before the
 *                               first probe lands, every account looks like
 *                               this; crying wolf on every cold start is how a
 *                               banner gets ignored on the day it is right.
 *   ANY ACCOUNT STILL USABLE  — one account with credit means work continues,
 *                               so there is nothing to warn about.
 */
export interface SpentAccount {
  id: string;
  label: string;
  /** Which pool ran out on this account. */
  scope: UsageScope;
  /** ms-epoch, when known. Absent when Anthropic named no reset. */
  resetsAt?: number;
}

export interface HostOutage {
  /** Every connected account, all of them spent, in the host's own order. */
  accounts: SpentAccount[];
  /** The first one to come back — what a person actually wants to know. */
  soonest?: SpentAccount;
}

export function hostOutage(
  accounts: readonly { id: string; label: string; connected: boolean; usage?: AccountUsage }[],
  now: number = Date.now(),
): HostOutage | null {
  const connected = accounts.filter((a) => a.connected);
  if (connected.length === 0) return null;

  const spent: SpentAccount[] = [];
  for (const a of connected) {
    const scope = blockingScope(a.usage, now);
    // No reading, or a reading that says this account is fine: either way we
    // cannot claim the host is out.
    if (scope === undefined) return null;
    const window = a.usage?.[scope];
    spent.push({
      id: a.id,
      label: a.label,
      scope,
      ...(window?.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
    });
  }

  const dated = spent.filter((s) => s.resetsAt !== undefined);
  const soonest =
    dated.length > 0 ? dated.reduce((a, b) => (a.resetsAt! <= b.resetsAt! ? a : b)) : undefined;
  return { accounts: spent, ...(soonest ? { soonest } : {}) };
}

/** `2 min ago` — how old a reading is, beside the thing it is a reading of. */
export function formatAgo(at: number | undefined, now: number = Date.now()): string | null {
  if (at === undefined || at === 0) return null;
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}
