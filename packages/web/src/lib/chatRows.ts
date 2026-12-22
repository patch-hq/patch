// The chat rows as the person left them: the server's rows with their changes still in the outbox applied.
import { useMemo } from 'react';
import {
  useChatList as useServerChatList,
  useChatRow as useServerChatRow,
  useChatsWithChanges,
  type ChatRow,
} from '@patch/client';

export const useChatList = (): ChatRow[] => useChatsWithChanges(useServerChatList());

export function useChatRow(chatId: string): ChatRow | undefined {
  const row = useServerChatRow(chatId);
  const rows = useMemo(() => (row ? [row] : []), [row]);
  return useChatsWithChanges(rows).find((r) => r.chatId === chatId);
}
