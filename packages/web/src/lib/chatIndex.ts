// The chat index: GET /api/chats, put into the chat store (spec/05 § Loading).
// One loader for every surface that shows the chat list: the app shell on a cold
// start, and the display page.

import { create } from 'zustand';
import { api } from '../api/rest.js';
import { rowFromServer, useChatStore } from '@patch/client';

/** Why the server refused the list, until a load succeeds. */
export const useChatIndexError = create<{ message: string | null }>(() => ({ message: null }));

export async function loadChatIndex(): Promise<Awaited<ReturnType<typeof api.listChats>>> {
  try {
    const r = await api.listChats();
    useChatStore.getState().hydrate(r.chats.map(rowFromServer));
    useChatIndexError.setState({ message: null });
    return r;
  } catch (e) {
    useChatIndexError.setState({ message: (e as Error).message });
    throw e;
  }
}
