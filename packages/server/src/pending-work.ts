// What a chat still has in flight — a self-wake or loop, an open goal, watches
// and sub-agents running — read off the server's mirror of the chat. The one
// place that decides a chat is "waiting" rather than finished, so the chat
// lists, `patch_peek` and what archive reports cancelling cannot disagree.

import { goalSetOpen, goalTitle, type ArchiveCancelled, type ChatInFlight } from '@patch/wire';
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

/** What archiving this chat stops: its in-flight work, plus a turn that is running. */
export function archiveCancelled(
  row: Pick<
    ChatSummary,
    'pendingWake' | 'goalSet' | 'backgroundTasks' | 'runningAgents' | 'chatStatus'
  >,
): ArchiveCancelled {
  const p = pendingWork(row);
  return {
    turn: row.chatStatus?.state === 'running',
    wake: p.wake
      ? { fireAt: p.wake.fireAt, ...(p.wake.every !== undefined ? { every: p.wake.every } : {}) }
      : null,
    goal: p.goal,
    watches: p.watches,
    agents: p.agents,
  };
}
