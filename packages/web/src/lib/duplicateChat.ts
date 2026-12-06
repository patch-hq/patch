// Duplicate a chat: a new chat on the same host, folder, model and account.
// The transcript is not copied — the host has no way to clone a session — so
// this is "another chat like this one", opened empty beside the original.
import { api, ApiError } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import type { ChatRow } from '../stores/types.js';
import { errorCopy } from '@patch/wire';

export async function duplicateChat(row: ChatRow): Promise<void> {
  try {
    const res = await api.createChat({
      hostId: row.hostId,
      folder: row.folder,
      ...(row.model ? { model: row.model } : {}),
      ...(row.preferredAccountId ? { preferredAccountId: row.preferredAccountId } : {}),
    });
    if (row.name) {
      const name = `${row.name} (copy)`;
      useChatStore.getState().patchRow(res.chatId, { name: name });
      await api.renameChat(res.chatId, name);
    }
    useLayoutStore.getState().showChat(res.chatId, { newGroup: true });
  } catch (err) {
    const detail = err instanceof ApiError ? err.message : (err as Error).message;
    useUiStore.getState().pushError(errorCopy.title('chatNotDuplicated'), { detail: detail });
  }
}
