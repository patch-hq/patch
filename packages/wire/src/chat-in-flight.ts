// What a chat still has in flight — a self-wake or loop, an open goal, watches, webhook
// subscriptions and sub-agents running — read off the mirror of the chat every surface already holds.
// The one place that decides a chat is "waiting" rather than finished, so the server's
// lists, `patch_peek`, the archive answer and the row line on web and phone agree.

import type { ChatInFlight } from './events.js';
import { goalSetOpen } from './goals.js';
import type { ChatSummary } from './chat-summary.js';
import { formatWakeAt } from './snooze-format.js';

type InFlightSource = Pick<ChatSummary, 'pendingWake' | 'goalSet'> &
  Partial<Pick<ChatSummary, 'backgroundTasks' | 'runningAgents'>> & {
    /** The webhook subscriptions and watches the server holds for the chat. Absent where only the row is known. */
    subscriptions?: number;
  };

/** A count the host has not reported (`null` or absent) stays unknown rather than becoming zero. */
export function pendingWork(row: InFlightSource): ChatInFlight {
  const backgroundTasks = row.backgroundTasks ?? null;
  const runningAgents = row.runningAgents ?? null;
  const tasks =
    backgroundTasks !== null && runningAgents !== null ? backgroundTasks - runningAgents : null;
  return {
    wake: row.pendingWake ?? null,
    goal:
      row.goalSet && goalSetOpen(row.goalSet)
        ? {
            title:
              row.goalSet.goals[Math.min(row.goalSet.current, row.goalSet.goals.length - 1)]!.title,
            phase: row.goalSet.phase,
          }
        : null,
    watches: row.subscriptions ? (tasks ?? 0) + row.subscriptions : tasks,
    agents: runningAgents,
  };
}

export type InFlightPartKind = 'wake' | 'watches' | 'agents' | 'goal';

export interface InFlightPart {
  kind: InFlightPartKind;
  text: string;
}

function everyText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** One short part per thing still pending, in the order a row shows them. Empty when nothing is. */
export function inFlightParts(p: ChatInFlight, now: number = Date.now()): InFlightPart[] {
  const parts: InFlightPart[] = [];
  if (p.wake) {
    parts.push({
      kind: 'wake',
      text:
        p.wake.every !== undefined
          ? `Wake every ${everyText(p.wake.every)}`
          : `Wake ${formatWakeAt(p.wake.fireAt, now)}`,
    });
  }
  if (p.watches) {
    parts.push({ kind: 'watches', text: `${p.watches} watch${p.watches === 1 ? '' : 'es'}` });
  }
  if (p.agents)
    parts.push({ kind: 'agents', text: `${p.agents} agent${p.agents === 1 ? '' : 's'}` });
  if (p.goal) parts.push({ kind: 'goal', text: `Goal: ${p.goal.title}` });
  return parts;
}
