// The display page's decisions, with no DOM (spec/16 § Screens): which of the
// four layouts a screen is in, how long a timer has left, and the clock text.
// Everything here is a pure function so it can be tested without a browser.

import type { ScreenPage } from '@patch/wire';

/** A timer as the control socket tells a screen (`timers` frame). */
export interface ScreenTimer {
  id: string;
  label: string;
  kind: 'timer' | 'alarm';
  endsAt: number;
  totalMs: number;
  state: 'running' | 'paused' | 'ringing';
  leftMs?: number;
}

export type ScreenView =
  /** A timer is going off: the alarm screen. */
  | { kind: 'alarm'; timer: ScreenTimer }
  /** Nothing is showing but a single timer: it fills the screen. */
  | { kind: 'one-timer'; timer: ScreenTimer }
  /** Pages are showing: the active one in the box, timers as bubbles over it. */
  | { kind: 'page'; pages: ScreenPage[]; active: ScreenPage; bubbles: ScreenTimer[] }
  /** Nothing is showing: the clock, with any timers as bubbles. */
  | { kind: 'idle'; bubbles: ScreenTimer[] };

/** The layout for what the screen holds. A ringing timer always wins; a lone timer fills an empty screen. */
export function chooseView(
  pages: readonly ScreenPage[],
  activeId: string | null,
  timers: readonly ScreenTimer[],
): ScreenView {
  const ringing = timers
    .filter((t) => t.state === 'ringing')
    .sort((a, b) => a.endsAt - b.endsAt)[0];
  if (ringing) return { kind: 'alarm', timer: ringing };
  if (pages.length === 0) {
    const only = timers.length === 1 ? timers[0] : undefined;
    if (only) return { kind: 'one-timer', timer: only };
    return { kind: 'idle', bubbles: [...timers] };
  }
  const active = pages.find((p) => p.id === activeId) ?? pages[pages.length - 1]!;
  return { kind: 'page', pages: [...pages], active, bubbles: [...timers] };
}

/**
 * The tab to show after the server's pages change: the page it just brought to
 * the front, else the one the user was on, else the most recent.
 */
export function pickActive(
  pages: readonly ScreenPage[],
  focus: string | null,
  previousFocus: string | null,
  current: string | null,
): string | null {
  if (pages.length === 0) return null;
  if (focus !== null && focus !== previousFocus && pages.some((p) => p.id === focus)) return focus;
  if (current !== null && pages.some((p) => p.id === current)) return current;
  return focus !== null && pages.some((p) => p.id === focus) ? focus : pages[pages.length - 1]!.id;
}

/** Ms a timer has left on this screen's clock; `skewMs` is the server's clock minus this one's. */
export function leftMs(t: ScreenTimer, nowMs: number, skewMs: number): number {
  if (t.state === 'paused') return t.leftMs ?? 0;
  if (t.state === 'ringing') return 0;
  return Math.max(0, t.endsAt - (nowMs + skewMs));
}

/** "6:24", "0:05", "1:02:03": whole seconds, rounded up so it never shows 0:00 while running. */
export function formatLeft(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The share of the ring still to run, 0 to 1. */
export function fractionLeft(t: ScreenTimer, nowMs: number, skewMs: number): number {
  return Math.min(1, Math.max(0, leftMs(t, nowMs, skewMs) / t.totalMs));
}

/** "14:32" and "Tuesday 1 December" for the clock. */
export function clockText(d: Date): { time: string; day: string } {
  return {
    time: d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }),
    day: d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }),
  };
}

/** What an alarm's "snooze" sets a new timer for. */
export const SNOOZE_SECONDS = 300;

/** "10 min", "1 h 30 min": a timer's whole length, for "of 10 min". */
export function formatTotal(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}

/** The label a timer is shown under. */
export function timerName(t: ScreenTimer): string {
  return t.label !== '' ? t.label : t.kind === 'alarm' ? 'Alarm' : 'Timer';
}

/** The device id inside a device token (its `surface_id` claim). Throws when the token is not one. */
export function deviceIdOf(token: string): string {
  const payload = token.split('.')[1];
  if (!payload) throw new Error('not a device token');
  const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
  const claims = JSON.parse(json) as { surface_id?: unknown; surface_kind?: unknown };
  if (typeof claims.surface_id !== 'string' || claims.surface_kind !== 'screen') {
    throw new Error('not a screen token');
  }
  return claims.surface_id;
}
