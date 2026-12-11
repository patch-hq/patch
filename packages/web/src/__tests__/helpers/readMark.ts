import { useChatStore } from '../../stores/chatStore.js';

/** What the server's read call leaves behind: the mark at the chat's newest agent message. */
export function serverRead(chatId: string): void {
  const row = useChatStore.getState().chats[chatId];
  if (row) useChatStore.getState().patchRow(chatId, { readSeq: row.lastMessageSeq ?? -1 });
}
