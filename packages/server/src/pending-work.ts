// What a chat still has in flight — a self-wake or loop, an open goal, watches
// and sub-agents running — read off the server's mirror of the chat. The one
// place that decides a chat is "waiting" rather than finished, so the chat
// lists, `patch_peek` and the archive route cannot disagree.

import { GOAL_PHASE_LABEL, goalSetOpen, goalTitle, type ChatInFlight } from '@patch/wire';
import type { ChatSummary } from './chat-registry.js';

export function pendingWork(
  row: Pick<ChatSummary, 'pendingWake' | 'goalSet' | 'backgroundTasks' | 'runningAgents'>,
): ChatInFlight {
  const { backgroundTasks, runningAgents } = row;
  return {
    wake: row.pendingWake,
    goal:
      row.goalSet && goalSetOpen(row.goalSet)
        ? {
            title: goalTitle(
              row.goalSet.goals[Math.min(row.goalSet.current, row.goalSet.goals.length - 1)]!,
            ),
            phase: row.goalSet.phase,
          }
        : null,
    watches:
      backgroundTasks !== null && runningAgents !== null ? backgroundTasks - runningAgents : null,
    agents: runningAgents,
  };
}

/** One line per thing still pending, empty when the chat has nothing in flight. */
export function describePending(p: ChatInFlight): string[] {
  const lines: string[] = [];
  if (p.wake) {
    lines.push(
      p.wake.every !== undefined
        ? `a recurring wake (every ${Math.round(p.wake.every / 1000)}s)`
        : `a wake due at ${new Date(p.wake.fireAt).toISOString()}`,
    );
  }
  if (p.goal)
    lines.push(`an open goal (${GOAL_PHASE_LABEL[p.goal.phase].toLowerCase()}): ${p.goal.title}`);
  if (p.watches) lines.push(`${p.watches} running watch${p.watches === 1 ? '' : 'es'}`);
  if (p.agents) lines.push(`${p.agents} running sub-agent${p.agents === 1 ? '' : 's'}`);
  return lines;
}
