// The last position another surface reported, and this surface's own scroll
// position in the open chat (spec/05 § Handover). The sync component in
// AppShell decides when to apply `remote`; this store only holds the facts.

import { create } from 'zustand';

export interface RemotePosition {
  page: 'chat' | 'jobs' | 'job' | 'pads' | 'pad' | 'settings';
  id?: string;
  seq?: number;
  surfaceId: string;
  surfaceKind?: string;
  updatedAt: number;
}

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
  remote: RemotePosition | null;
  /** Server stamp of the newest position applied here or authored here. */
  handledAt: number;
  /** Top-of-viewport message seq of the open chat; null when at the latest. */
  scroll: { chatId: string; seq: number | null } | null;
  /** Every chat's last scroll position this session; what reopening a chat restores. */
  chats: Record<string, ChatScroll>;
  /** The launch snapshot has arrived (the first position event of the session). */
  received: boolean;
  applyUpdated(pos: RemotePosition, ownSurfaceId: string | null): void;
  markHandled(updatedAt: number): void;
  setScroll(chatId: string, pos: ChatScroll): void;
}

export const useViewPositionStore = create<ViewPositionState>((set) => ({
  remote: null,
  handledAt: 0,
  scroll: null,
  chats: {},
  received: false,
  // The first event is the launch snapshot and is kept even when this surface
  // wrote it: a restart is the same surface, and is how it finds its way back
  // to the chat and position it closed on. Later events from this surface are
  // only echoes.
  applyUpdated: (pos, ownSurfaceId) =>
    set((s) =>
      pos.surfaceId === ownSurfaceId && s.received
        ? { handledAt: Math.max(s.handledAt, pos.updatedAt) }
        : { remote: pos, received: true },
    ),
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
