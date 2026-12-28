import type { ChatRow } from './row.js';
import type { ChatEventEntry } from './types.js';

/**
 * The seq of the oldest card a parked chat waits on, when something came after it: cards asked together are
 * answered in any order, so the end of the transcript need not show what is waiting. Null when it does.
 */
export function waitingCardAbove(
  row: Pick<ChatRow, 'chatStatus'> | undefined,
  timeline: readonly ChatEventEntry[],
): number | null {
  if (row?.chatStatus?.state !== 'waiting_for_user') return null;
  const at = timeline.findIndex(
    (e) => e.kind === 'permission' && e.permissionResolved === undefined,
  );
  if (at === -1 || at === timeline.length - 1) return null;
  return timeline[at]!.seq ?? null;
}
