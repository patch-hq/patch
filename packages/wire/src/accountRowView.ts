// What an account row shows and when, decided once so every surface agrees
// (Settings → Providers on the web, the phone's list). A surface draws what
// these return and adds no rule of its own.

import { accountStateRunnable, describeAccountState, type AccountState } from './accountState.js';
import type { RateLimitWindow } from './events.js';
import { rateLimitWindowState } from './usageWindows.js';

export type RowWindowScope = 'session' | 'week' | 'overage';
export type RowUsage = Partial<Record<RowWindowScope, RateLimitWindow>>;

/** The one line saying why an account cannot run; null while it can, since a healthy row says nothing. */
export function accountStateLine(
  state: AccountState | undefined,
  formatTime: (at: number) => string,
): string | null {
  return state === undefined || accountStateRunnable(state)
    ? null
    : describeAccountState(state, formatTime);
}

/**
 * The windows a row draws, in the provider's order. The 5-hour window is
 * always drawn, so a view that skips it never reads as "no limit". Extra usage
 * is drawn only when it is on: an add-on that was never bought is not news.
 */
export function visibleWindows(
  usage: RowUsage,
  windows: readonly RowWindowScope[],
): { scope: RowWindowScope; window: RateLimitWindow | undefined }[] {
  return windows.flatMap((scope) => {
    const window = usage[scope];
    if (
      scope === 'overage' &&
      (window === undefined || rateLimitWindowState(scope, window) === 'off')
    )
      return [];
    if (window === undefined && scope !== 'session') return [];
    return [{ scope, window }];
  });
}

export type BarTone = 'ok' | 'warn' | 'blocked';

/** How a window's bar is coloured: a full or refused window is the warning colour, whatever else is said of it. */
export function barTone(scope: RowWindowScope, window: RateLimitWindow): BarTone {
  const state = rateLimitWindowState(scope, window);
  if (state === 'blocked') return 'blocked';
  return state === 'warn' || (window.utilization ?? 0) >= 1 ? 'warn' : 'ok';
}
