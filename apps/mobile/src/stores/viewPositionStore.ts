// The handover offer on screen, and this surface's own scroll position in the open chat
// (spec/05 § Handover). ViewPositionSync decides; this store only holds the facts.

import { createAccountStore } from '@patch/client';
import type { RemotePosition } from '@patch/client';

interface ViewPositionState {
  /** A missed move offered as "Continue from …"; null when none is on screen. */
  offer: RemotePosition | null;
  /** Message seq under the middle of the open chat's viewport; null at the latest. */
  scroll: { chatId: string; seq: number | null } | null;
  setOffer(offer: RemotePosition | null): void;
  setScroll(chatId: string, seq: number | null): void;
}

export const useViewPositionStore = createAccountStore<ViewPositionState>((set) => ({
  offer: null,
  scroll: null,
  setOffer: (offer) => set({ offer }),
  // The same place again is not a change: a fresh object would re-run the
  // report and look like a move (spec/05 § Handover — Reporting).
  setScroll: (chatId, seq) =>
    set((s) =>
      s.scroll?.chatId === chatId && s.scroll.seq === seq ? s : { scroll: { chatId, seq } },
    ),
}));
