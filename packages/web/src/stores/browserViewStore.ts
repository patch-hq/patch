// How this window shows a chat's browser outside the pane layout: `mini` is the small floating
// preview. Absent: only the bar in the chat, or a browser tab. Whether a browser tab is open in
// the pane layout is the layout's to say.

import { create } from 'zustand';

export type BrowserViewMode = 'mini';

interface BrowserViewState {
  views: Record<string, BrowserViewMode | undefined>;
  setView(chatId: string, mode: BrowserViewMode | undefined): void;
}

export const useBrowserViewStore = create<BrowserViewState>((set) => ({
  views: {},
  setView: (chatId, mode) => set((s) => ({ views: { ...s.views, [chatId]: mode } })),
}));
