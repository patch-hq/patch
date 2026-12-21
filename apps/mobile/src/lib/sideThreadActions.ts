// spec/15 § Side threads screen — the triggers that open it (long-press menu, branch-again). The
// frames it sends live in @patch/client.

import { headCodePoints } from '@patch/wire';
import { startSideThread as start } from '@patch/client';
import { useSideThreadsStore } from '../stores/sideThreadsStore';

/** The `Off "…"` line over a side thread: the quoted message, cut on a code point. */
export function offQuoteLabel(quoted: string): string {
  return `Off "${headCodePoints(quoted, 90)}"`;
}

/** The long-press TRIGGER: opens the draft, cursor in its composer. Nothing sent to the host yet. */
export function openSideThreadDraft(
  chatId: string,
  seq: number,
  quotedMessage: string,
  fromBranchId?: string,
): void {
  useSideThreadsStore.getState().openDraft(chatId, {
    seq,
    quotedMessage,
    ...(fromBranchId !== undefined ? { fromBranchId } : {}),
  });
}

/** "IN THE MAIN CHAT" marker: opens the screen on an EXISTING side thread's tab (not a draft). */
export function openExistingSideThread(chatId: string, branchId: string): void {
  useSideThreadsStore.getState().openThread(chatId, branchId);
}

export function startSideThread(
  chatId: string,
  seq: number,
  message: string,
  fromBranchId?: string,
): void {
  start(useSideThreadsStore.getState(), chatId, seq, message, fromBranchId);
}
