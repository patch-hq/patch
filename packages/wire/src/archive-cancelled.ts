// What archiving a chat cancelled: the answer to `POST /api/chats/:id/archive` carries it, and
// every surface says it in the same plain words. Archive is never refused for pending work
// (spec/04 § Lifecycle); the caller is told what stopped instead.

import { GOAL_PHASE_LABEL, type GoalPhase } from './goals.js';

export interface ArchiveCancelled {
  /** A turn was running and was stopped, as Stop stops it. */
  turn: boolean;
  /** A self-wake or loop timer that will no longer fire. */
  wake: { fireAt: number; every?: number } | null;
  /** The open goal, now dropped. */
  goal: { title: string; phase: GoalPhase } | null;
  /** Running watches, now stopped; null when the host does not report them. */
  watches: number | null;
  /** Running sub-agents, now stopped; null when the host does not report them. */
  agents: number | null;
}

export function nothingCancelled(c: ArchiveCancelled | undefined | null): boolean {
  return !c || (!c.turn && !c.wake && !c.goal && !(c.watches ?? 0) && !(c.agents ?? 0));
}

function when(fireAt: number, now: number, timeZone?: string): string {
  const opts = timeZone ? { timeZone } : {};
  const at = new Date(fireAt);
  const day = (d: Date): string => d.toLocaleDateString('en-GB', { ...opts });
  const time = at.toLocaleTimeString('en-GB', { ...opts, hour: '2-digit', minute: '2-digit' });
  if (day(at) === day(new Date(now))) return `at ${time}`;
  if (fireAt - now < 6 * 86_400_000) {
    return `${at.toLocaleDateString('en-GB', { ...opts, weekday: 'long' })} ${time}`;
  }
  return `${at.toLocaleDateString('en-GB', { ...opts, day: 'numeric', month: 'short' })} ${time}`;
}

/** One phrase per thing cancelled, e.g. "its Monday 09:00 wake". Empty when nothing was. */
export function describeCancelled(
  c: ArchiveCancelled,
  opts: { now?: number; timeZone?: string } = {},
): string[] {
  const now = opts.now ?? Date.now();
  const out: string[] = [];
  if (c.turn) out.push('its running turn');
  if (c.wake) {
    out.push(
      c.wake.every !== undefined
        ? `its recurring wake (every ${Math.max(1, Math.round(c.wake.every / 1000))}s)`
        : `its wake ${when(c.wake.fireAt, now, opts.timeZone)}`,
    );
  }
  if (c.goal) {
    out.push(`its open goal (${GOAL_PHASE_LABEL[c.goal.phase].toLowerCase()}): ${c.goal.title}`);
  }
  if (c.watches) out.push(`${c.watches} running watch${c.watches === 1 ? '' : 'es'}`);
  if (c.agents) out.push(`${c.agents} running sub-agent${c.agents === 1 ? '' : 's'}`);
  return out;
}

/** "Cancelled its wake Monday 09:00 and 2 running watches.", or null when nothing was in flight. */
export function archiveCancelledNote(
  c: ArchiveCancelled | undefined | null,
  opts: { now?: number; timeZone?: string } = {},
): string | null {
  const parts = c ? describeCancelled(c, opts) : [];
  if (parts.length === 0) return null;
  const list =
    parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Cancelled ${list}.`;
}

/** The whole confirmation: "Archived." or "Archived. Cancelled its wake Monday 09:00." */
export function archiveConfirmation(
  c: ArchiveCancelled | undefined | null,
  opts: { now?: number; timeZone?: string } = {},
): string {
  const note = archiveCancelledNote(c, opts);
  return note ? `Archived. ${note}` : 'Archived.';
}
