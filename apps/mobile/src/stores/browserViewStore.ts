// How this phone shows a chat's browser: only the bar, the live card above the composer, or open
// over the whole screen.

import { createAccountStore } from '@patch/client';

/** `card`: live above the composer. `open`: over the whole screen. Absent: only the bar. */
type BrowserViewMode = 'card' | 'open';

interface BrowserViewState {
  views: Record<string, BrowserViewMode | undefined>;
  setView(chatId: string, mode: BrowserViewMode | undefined): void;
}

export const useBrowserViewStore = createAccountStore<BrowserViewState>((set) => ({
  views: {},
  setView: (chatId, mode) => set((s) => ({ views: { ...s.views, [chatId]: mode } })),
}));
