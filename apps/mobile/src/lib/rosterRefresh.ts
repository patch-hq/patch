// Re-fetch the chat roster and fold it into the store. bootstrap() does this at cold start; a surface that
// outlives a dropped socket has missed every chat.state / chat.spawned / delete fanned out meanwhile, and the
// feed only covers chats it holds a transcript for. The device's list stays on screen until the server's
// answer replaces it, and a refusal is reported only when there is no list to show.

import { api } from '../api/rest';
import { rowFromServer, useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { errorCopy } from '@patch/wire';

export async function refreshRoster(): Promise<void> {
  try {
    const list = await api.listChats({ snoozed: 'include' });
    useChatStore.getState().hydrate(list.chats.map(rowFromServer));
  } catch (e) {
    if (Object.keys(useChatStore.getState().chats).length > 0) {
      console.error('chat list refresh:', (e as Error).message);
      return;
    }
    useUiStore.getState().pushError(errorCopy.title('loadChatsFailed'), { detail: e as Error });
  }
}
