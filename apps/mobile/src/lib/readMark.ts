// Reading a chat is the server's to record (spec/05 § Chat status): this asks, and the new mark
// comes back as the chat's `chat.state`.

import React from 'react';
import { AppState } from 'react-native';
import { errorCopy, isUnread } from '@patch/wire';
import { api } from '../api/rest';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';

export function markChatRead(chatId: string): void {
  api.markChatsRead([chatId]).catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.failed('update'), { detail: e.message });
  });
}

/** While the chat is open, the app in front and the chat unread, mark it read once per new agent message. */
export function useMarkOpenChatRead(chatId: string): void {
  const [foreground, setForeground] = React.useState(AppState.currentState === 'active');
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(s === 'active'));
    return () => sub.remove();
  }, []);
  const lastMessageSeq = useChatStore((s) => s.chats[chatId]?.lastMessageSeq);
  const unread = useChatStore((s) => {
    const row = s.chats[chatId];
    return row !== undefined && isUnread(row);
  });
  React.useEffect(() => {
    if (foreground && unread) markChatRead(chatId);
  }, [chatId, foreground, unread, lastMessageSeq]);
}
