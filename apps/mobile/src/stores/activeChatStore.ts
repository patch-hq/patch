import { create } from 'zustand';

interface ActiveChatState {
  /** The chat on screen, or null. */
  activeChatId: string | null;
  setActiveChat(chatId: string | null): void;
}

export const useActiveChatStore = create<ActiveChatState>((set) => ({
  activeChatId: null,
  setActiveChat: (activeChatId) => set({ activeChatId }),
}));
