import { createAccountStore } from '@patch/client';

interface ActiveChatState {
  /** The chat on screen, or null. */
  activeChatId: string | null;
  setActiveChat(chatId: string | null): void;
}

export const useActiveChatStore = createAccountStore<ActiveChatState>((set) => ({
  activeChatId: null,
  setActiveChat: (activeChatId) => set({ activeChatId }),
}));
