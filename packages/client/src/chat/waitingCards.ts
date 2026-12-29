import type { ChatRow } from './row.js';
import type { ChatEventEntry } from './types.js';

export interface WaitingCards {
  /** Oldest first, and never empty. */
  seqs: readonly [number, ...number[]];
  /** Nothing came after the oldest, so the end of the transcript shows it. */
  last: boolean;
}

/** The cards a parked chat waits on: cards asked together are answered in any order. */
export function waitingCards(
  row: Pick<ChatRow, 'chatStatus'> | undefined,
  timeline: readonly ChatEventEntry[],
): WaitingCards | null {
  if (row?.chatStatus?.state !== 'waiting_for_user') return null;
  const [first, ...rest] = timeline.flatMap((e) =>
    e.kind === 'permission' && e.permissionResolved === undefined && e.seq !== undefined
      ? [e.seq]
      : [],
  );
  if (first === undefined) return null;
  return { seqs: [first, ...rest], last: timeline.at(-1)?.seq === first };
}
