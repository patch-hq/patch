// What this device has sent to a side thread that the thread does not show yet (spec/04 § Side threads).
// A side branch is not broadcast live, so its panel draws these itself, from the outbox.

import type { ChatInputEvent, ChatSideRequestEvent } from '@patch/wire';
import type { ChangeEntry, QueueEntry } from '@patch/outbox';
import { useEffect, useMemo, useState } from 'react';
import { useOutboxVersion } from '../changes/hooks.js';
import { sideLane } from '../changes/kinds.js';
import { outbox } from '../delivery/outbox.js';
import { useDeliveryState, type DeliveryState } from '../delivery/state.js';
import type { SideThreadDraft } from '../stores/sideThreadsStore.js';

export interface BranchSend {
  lane: string;
  localId: string;
  message: string;
}

const isInput = (e: QueueEntry): e is ChangeEntry =>
  e.kind === 'change' && e.name === 'chat.sideInput';

const sendOf = (e: ChangeEntry): BranchSend => ({
  lane: e.lane,
  localId: e.localId,
  message: (e.body as ChatInputEvent).message,
});

const waitingIn = (lane: string): BranchSend[] =>
  outbox
    .inLane(lane)
    .filter(isInput)
    .sort((a, b) => a.at - b.at)
    .map(sendOf);

/**
 * Messages sent to a branch from here that `events`, its own transcript, does not hold yet. One the server took stays
 * until the transcript has it, so it never vanishes in between; one that is discarded goes at once.
 */
export function useBranchSends(
  chatId: string,
  branchId: string,
  events: readonly { localId?: string | undefined }[],
): BranchSend[] {
  const lane = sideLane(chatId, branchId);
  const [sends, setSends] = useState(() => waitingIn(lane));
  useEffect(() => {
    setSends(waitingIn(lane));
    return outbox.subscribe((change) => {
      if (change.type === 'remove') {
        if (change.lane !== lane || change.delivered) return;
        setSends((all) => all.filter((s) => s.localId !== change.localId));
        return;
      }
      const { entry } = change;
      if (!isInput(entry) || entry.lane !== lane) return;
      setSends((all) =>
        all.some((s) => s.localId === entry.localId) ? all : [...all, sendOf(entry)],
      );
    });
  }, [lane]);
  const shown = new Set(events.map((e) => e.localId));
  return sends.filter((s) => !shown.has(s.localId));
}

export interface PendingChange {
  lane: string;
  localId: string;
  state: DeliveryState;
}

/** The send back of a branch that the server has not taken, if there is one. */
export function useSendBackPending(chatId: string, branchId: string): PendingChange | null {
  const lane = sideLane(chatId, branchId);
  const v = useOutboxVersion();
  const entry = useMemo(
    () => outbox.inLane(lane).find((e) => e.kind === 'change' && e.name === 'chat.sendBack'),
    [lane, v],
  );
  const localId = entry?.localId ?? '';
  const state = useDeliveryState(chatId, localId, { lane });
  return entry ? { lane, localId, state } : null;
}

/**
 * The side thread `draft` asked for, from Send until its branch arrives: what was asked and where it stands. `expecting`
 * is the store's own flag that a tab is coming; while the host is away the server holds the request, and it stays so.
 */
export function useDraftSend(
  chatId: string,
  draft: SideThreadDraft,
  expecting: boolean,
): (PendingChange & { message: string }) | null {
  const v = useOutboxVersion();
  const entry = useMemo(
    () =>
      outbox.list().find((e): e is ChangeEntry => {
        if (e.kind !== 'change' || e.name !== 'chat.side') return false;
        const b = e.body as ChatSideRequestEvent;
        return b.chatId === chatId && b.seq === draft.seq && b.branchId === draft.fromBranchId;
      }),
    [chatId, draft, v],
  );
  const [asked, setAsked] = useState<string | null>(null);
  const message = (entry?.body as ChatSideRequestEvent | undefined)?.message;
  useEffect(() => {
    if (message !== undefined) setAsked(message);
  }, [message]);
  const lane = entry?.lane ?? chatId;
  const localId = entry?.localId ?? '';
  const state = useDeliveryState(chatId, localId, {
    lane,
    held: expecting && !entry && asked !== null,
  });
  if (message !== undefined) return { lane, localId, state, message };
  return asked !== null && expecting && state.phase === 'waiting'
    ? { lane, localId, state, message: asked }
    : null;
}
