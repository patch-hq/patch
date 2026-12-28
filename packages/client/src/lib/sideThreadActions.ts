// Side threads (spec/04 § Side threads): the frames a thread's trigger and its panel send, and the
// transcript cut that belongs to the thread itself. Each surface owns its own store, passed in.

import type { SideThreadsCore } from '../stores/sideThreadsStore.js';
import { errorCopy } from '@patch/wire';
import { changeNow, submitChange } from '../changes/submit.js';
import { outbox } from '../delivery/outbox.js';
import { platform } from '../platform.js';
import { sendRefused, storageWorked } from './storageRefused.js';

function makeLocalId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Start a side thread off the message at `seq` and arm the store to open on the branch this grows
 * the chat's graph by (its id is minted by the host). `fromBranchId` is set when branching again
 * from inside another side thread.
 */
export function startSideThread(
  store: Pick<SideThreadsCore, 'expectNewTab' | 'cancelNewTab'>,
  chatId: string,
  seq: number,
  message: string,
  fromBranchId?: string,
): void {
  const localId = makeLocalId('side');
  store.expectNewTab(chatId);
  // Discarded, or never kept by the device: no tab is coming, and another surface's branch must not
  // be taken for this one's (it would drop the unsent draft).
  const unwatch = outbox.subscribe((change) => {
    if (change.type !== 'remove' || change.localId !== localId) return;
    unwatch();
    if (!change.delivered) store.cancelNewTab(chatId);
  });
  changeNow('chat.side', {
    type: 'chat.side_request',
    chatId,
    seq,
    message,
    localId,
    ...(fromBranchId !== undefined ? { branchId: fromBranchId } : {}),
  });
}

/** Send to a side thread. Resolves false when the device could not keep it (which it has said): the text is still the person's. */
export async function sendToBranch(
  chatId: string,
  branchId: string,
  message: string,
): Promise<boolean> {
  try {
    await submitChange('chat.sideInput', {
      type: 'chat.input',
      chatId,
      branchId,
      message,
      localId: makeLocalId('branch-input'),
    });
    storageWorked();
    return true;
  } catch (e) {
    sendRefused(e);
    return false;
  }
}

export function stopBranch(chatId: string, branchId: string): void {
  submitChange('chat.stop', { chatId, branchId }).catch((e: unknown) =>
    platform().toast.error(errorCopy.failed('stop'), { detail: e as Error }),
  );
}

export function sendBackToChat(chatId: string, branchId: string): void {
  changeNow('chat.sendBack', { chatId, branchId });
}

/**
 * A side thread's track is its own records PLUS every ancestor message up to the fork point, so the
 * history read carries the whole parent conversation. The thread's own transcript is what follows
 * the fork point.
 */
export function ownThreadEvents<T extends { seq: number }>(
  events: readonly T[],
  forkFromSeq: number | null | undefined,
): T[] {
  return forkFromSeq === null || forkFromSeq === undefined
    ? [...events]
    : events.filter((e) => e.seq > forkFromSeq);
}
