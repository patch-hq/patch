// What archiving a chat stops, read off the same in-flight view the lists show.

import { pendingWork, type ArchiveCancelled } from '@patch/wire';
import type { ChatSummary } from '@patch/wire';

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
