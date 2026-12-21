// spec/14 § Side threads panel — the triggers that open the panel. The frames it sends live in
// @patch/client.

import { startSideThread as start } from '@patch/client';
import { useSideThreadsStore } from '../stores/sideThreadsStore.js';

/** The hover button / context menu TRIGGER: opens the panel on an empty draft, cursor in its
 * composer. Nothing is sent to the host until `startSideThread`, once the user types something. */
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

/** "IN THE MAIN CHAT" marker: opens the panel on an EXISTING side thread's tab (not a draft). */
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
