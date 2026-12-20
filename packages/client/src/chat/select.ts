import React from 'react';
import { useChatStore } from './store.js';
import type { ChatRow } from './row.js';

/** One chat's row; the caller renders again only when that row changes. */
export function useChatRow(chatId: string): ChatRow | undefined {
  return useChatStore((s) => s.chats[chatId]);
}

/** A copy of every row, taken again whenever any row moves. */
export function useChatRows(): Record<string, ChatRow> {
  const version = useChatStore((s) => s.rowsVersion);
  return React.useMemo(() => ({ ...useChatStore.getState().chats }), [version]);
}
