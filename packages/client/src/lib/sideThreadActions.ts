// Side threads (spec/04 § Side threads): the frames a thread's trigger and its panel send, and the
// transcript cut that belongs to the thread itself. Each surface owns its own store, passed in.

import type { SideThreadsCore } from '../stores/sideThreadsStore.js';
import { errorCopy } from '@patch/wire';
import { submitChange } from '../changes/submit.js';
import { platform } from '../platform.js';
import { sendAction } from './sendAction.js';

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
  store.expectNewTab(chatId);
  const sent = sendAction('send', {
    type: 'chat.side_request',
    chatId,
    seq,
    message,
    localId: makeLocalId('side'),
    ...(fromBranchId !== undefined ? { branchId: fromBranchId } : {}),
  });
  // Nothing was asked for, so no tab is coming: another surface's branch must not be taken for
  // this one's (it would drop the unsent draft).
  if (!sent) store.cancelNewTab(chatId);
}

export function sendToBranch(chatId: string, branchId: string, message: string): void {
  sendAction('send', {
    type: 'chat.input',
    chatId,
    branchId,
    message,
    localId: makeLocalId('branch-input'),
  });
}

export function stopBranch(chatId: string, branchId: string): void {
  submitChange('chat.stop', { chatId, branchId }).catch((e: unknown) =>
    platform().toast.error(errorCopy.failed('stop'), { detail: e as Error }),
  );
}

export function sendBackToChat(chatId: string, branchId: string): void {
  sendAction('send', { type: 'chat.send_back_request', chatId, branchId });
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
