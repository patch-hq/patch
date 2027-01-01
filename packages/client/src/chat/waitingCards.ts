import { requestCard } from '@patch/wire';
import { askedOf } from '../permissions/askedOf.js';
import type { ChatRow } from './row.js';
import type { ChatEventEntry } from './types.js';

export interface WaitingCards {
  /** Oldest first, and never empty. */
  seqs: readonly [number, ...number[]];
  /** Nothing came after the oldest, so the end of the transcript shows it. */
  last: boolean;
}

/** The questions in the transcript a parked chat waits on: asked together they are answered in any order. A request waits in the dock. */
export function waitingCards(
  row: Pick<ChatRow, 'chatStatus'> | undefined,
  timeline: readonly ChatEventEntry[],
): WaitingCards | null {
  if (row?.chatStatus?.state !== 'waiting_for_user') return null;
  const [first, ...rest] = timeline.flatMap((e) =>
    e.kind === 'permission' &&
    e.permissionResolved === undefined &&
    e.seq !== undefined &&
    requestCard(askedOf(e)) === 'question'
      ? [e.seq]
      : [],
  );
  if (first === undefined) return null;
  return { seqs: [first, ...rest], last: timeline.at(-1)?.seq === first };
}
