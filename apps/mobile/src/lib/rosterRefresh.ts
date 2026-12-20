// Re-fetch the chat roster and fold it into the store. bootstrap() does this
// once at cold start; a surface that outlives a dropped socket (or a long
// stretch in the background) has missed every chat.state / chat.spawned /
// delete fanned out meanwhile, and the feed only covers chats it holds a
// transcript for. NO FALLBACK: a failed refresh is shown, not swallowed. A refresh the
// network never carried waits for the link and runs again (whenReached).

import { api } from '../api/rest';
import { useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { toChatListRow } from './chatListRow';
import { errorCopy, whenReached } from '@patch/wire';

export async function refreshRoster(): Promise<void> {
  try {
    const list = await whenReached(() => api.listChats({ snoozed: 'include' }));
    useChatStore.getState().hydrate(list.chats.map(toChatListRow));
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.title('loadChatsFailed'), { detail: e as Error });
  }
}
