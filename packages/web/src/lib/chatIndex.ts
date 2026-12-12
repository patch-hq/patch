// The chat index: GET /api/chats, put into the chat store (spec/05 § Loading).
// One loader for every surface that shows the chat list: the app shell on a cold
// start, and the display page.

import { whenReached } from '@patch/wire';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { rowFromServer } from './queryRows.js';

export async function loadChatIndex(): Promise<Awaited<ReturnType<typeof api.listChats>>> {
  const r = await whenReached(() => api.listChats());
  useChatStore.getState().hydrate(r.chats.map(rowFromServer));
  return r;
}
