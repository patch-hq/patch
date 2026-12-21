// The Threads panel's bookkeeping (spec/14 § Side threads panel): the shared per-chat tab core, plus
// what only this window has: which chat's panel is open, whether it is popped out, the tabs the user
// closed and the order they dragged the rest into. Session-only, like `toolsPanelChatId`: the panel
// is a working surface for the conversation on screen, not standing layout.
//
// The list of tabs is derived from the chat's `sideThread` branches, in creation order, minus what
// is closed here. Closing a tab only hides it: the thread stays a real branch, re-openable from its
// marker.

import { create } from 'zustand';
import { createSideThreadsCore, type SideThreadsCore } from '@patch/client';

interface SideThreadsPanelState extends SideThreadsCore {
  /** Which chat's panel is open, or null when the panel is closed. */
  panelChatId: string | null;
  /** Popped out: a floating window that stays while the user changes chats. */
  poppedOut: boolean;
  /** Tabs closed by the user per chat: hidden from the bar, branch still exists. */
  closedTabsByChatId: Record<string, string[]>;
  /** Drag-reordered tab sequence per chat. Branches not listed sort after, in creation order. */
  tabOrderByChatId: Record<string, string[]>;
  setPoppedOut(v: boolean): void;
  closePanel(): void;
  /** Hide a tab. The thread (branch) itself is untouched. */
  closeTab(chatId: string, branchId: string): void;
  reorderTabs(chatId: string, order: string[]): void;
}

export const useSideThreadsStore = create<SideThreadsPanelState>((set) => ({
  // Opening a tab opens the panel on its chat and re-opens the tab if it was closed.
  ...createSideThreadsCore<SideThreadsPanelState>(set, (s, chatId, tab) => ({
    panelChatId: chatId,
    closedTabsByChatId: {
      ...s.closedTabsByChatId,
      [chatId]: (s.closedTabsByChatId[chatId] ?? []).filter((id) => id !== tab),
    },
  })),
  panelChatId: null,
  poppedOut: false,
  closedTabsByChatId: {},
  tabOrderByChatId: {},
  setPoppedOut: (poppedOut) => set({ poppedOut }),
  closePanel: () => set({ panelChatId: null }),
  closeTab(chatId, branchId) {
    set((s) => {
      const closed = s.closedTabsByChatId[chatId] ?? [];
      if (closed.includes(branchId)) return s;
      return { closedTabsByChatId: { ...s.closedTabsByChatId, [chatId]: [...closed, branchId] } };
    });
  },
  reorderTabs: (chatId, order) =>
    set((s) => ({ tabOrderByChatId: { ...s.tabOrderByChatId, [chatId]: order } })),
}));

/** Order `branchIds` (sideThread branches, creation order) per the drag-reorder
 * override, unlisted ones appended in their given order. */
export function orderTabs(branchIds: string[], order: string[] | undefined): string[] {
  if (!order || order.length === 0) return branchIds;
  const known = new Set(branchIds);
  const ordered = order.filter((id) => known.has(id));
  const rest = branchIds.filter((id) => !ordered.includes(id));
  return [...ordered, ...rest];
}
