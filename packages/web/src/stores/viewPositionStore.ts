// This surface's own scroll position in the open chat, and the newest position it has settled
// (spec/05 § Handover). The sync component in AppShell decides when to apply the remote position.

import { create } from 'zustand';

/** A message and how far its top is scrolled past the viewport's top edge. */
export interface ScrollAnchor {
  seq: number;
  delta: number;
}

/** Where a chat's transcript was left: pinned to the end, or at an anchor (raw offset when none renders). */
export interface ChatScroll {
  offset: number;
  atBottom: boolean;
  anchor: ScrollAnchor | null;
}

interface ViewPositionState {
  /** Server stamp of the newest remote position settled here. */
  handledAt: number;
  /** The window was opened at an address that names a page: a choice no snapshot overrides. */
  launchTarget: boolean;
  /** Top-of-viewport message seq of the open chat; null when at the latest. */
  scroll: { chatId: string; seq: number | null } | null;
  /** Every chat's last scroll position this session; what reopening a chat restores. */
  chats: Record<string, ChatScroll>;
  markHandled(updatedAt: number): void;
  setScroll(chatId: string, pos: ChatScroll): void;
}

export const useViewPositionStore = create<ViewPositionState>((set) => ({
  handledAt: 0,
  launchTarget: false,
  scroll: null,
  chats: {},
  markHandled: (updatedAt) => set((s) => ({ handledAt: Math.max(s.handledAt, updatedAt) })),
  // The handover report only changes when the top message does: the same place
  // again is not a move (spec/05 § Handover — Reporting).
  setScroll: (chatId, pos) =>
    set((s) => {
      const seq = pos.anchor?.seq ?? null;
      const same = s.scroll?.chatId === chatId && s.scroll.seq === seq;
      return { chats: { ...s.chats, [chatId]: pos }, ...(same ? {} : { scroll: { chatId, seq } }) };
    }),
}));
