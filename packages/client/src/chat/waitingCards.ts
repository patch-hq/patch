import { ASK_USER_QUESTION } from '@patch/wire';
import type { ChatRow } from './row.js';
import type { ChatEventEntry } from './types.js';

export interface WaitingCards {
  /** Oldest first, and never empty. */
  seqs: readonly [number, ...number[]];
  /** Nothing came after the oldest, so the end of the transcript shows it. */
  last: boolean;
}

/** The question cards a parked chat waits on: cards asked together are answered in any order. Requests wait in the dock. */
export function waitingCards(
  row: Pick<ChatRow, 'chatStatus'> | undefined,
  timeline: readonly ChatEventEntry[],
): WaitingCards | null {
  if (row?.chatStatus?.state !== 'waiting_for_user') return null;
  const [first, ...rest] = timeline.flatMap((e) =>
    e.kind === 'permission' &&
    e.tool === ASK_USER_QUESTION &&
    e.permissionResolved === undefined &&
    e.seq !== undefined
      ? [e.seq]
      : [],
  );
  if (first === undefined) return null;
  return { seqs: [first, ...rest], last: timeline.at(-1)?.seq === first };
}
