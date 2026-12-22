import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useChatStore } from './store.js';
import { listedById, listedRows, type ChatRow } from './row.js';

/** One chat's row; the caller renders again only when that row changes. */
export function useChatRow(chatId: string): ChatRow | undefined {
  return useChatStore((s) => s.chats[chatId]);
}

/** The rows for these ids, in order; the caller renders again only when one of them changes. */
export function useChatRowsOf(chatIds: readonly string[]): Array<ChatRow | undefined> {
  return useChatStore(useShallow((s) => chatIds.map((id) => s.chats[id])));
}

/** The first chat open in this folder on this host; the caller renders again only when that answer changes. */
export function useChatIdIn(hostId: string, folder: string): string | undefined {
  return useChatStore(
    (s) => listedRows(s.chats).find((c) => c.hostId === hostId && c.folder === folder)?.chatId,
  );
}

/** Every listed row, taken again when any row moves. For views that list the whole roster. */
export function useChatList(): ChatRow[] {
  const version = useChatStore((s) => s.rowsVersion);
  return React.useMemo(() => listedRows(useChatStore.getState().chats), [version]);
}

/** Every listed row by chat id, taken again when any row moves. For views that list the whole roster and look chats up by id. */
export function useChatRows(): Record<string, ChatRow> {
  const version = useChatStore((s) => s.rowsVersion);
  return React.useMemo(() => listedById(useChatStore.getState().chats), [version]);
}
