import type { ChatContextUsage, RateLimitWindow } from '@patch/wire';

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
