// Reading a chat is the server's to record (spec/05 § Chat status): this asks, and the new mark
// comes back as the chat's `chat.state`.

import React from 'react';
import { AppState } from 'react-native';
import { isUnread } from '@patch/wire';
import { submitChange, useChatStore } from '@patch/client';

export function markChatRead(chatId: string): void {
  void submitChange('chat.read', { chatId });
}

/** While the chat is in front (not behind one of its files), the app in front and the chat unread, mark it read once per new agent message. */
export function useMarkOpenChatRead(chatId: string, inFront: boolean): void {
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
    if (foreground && inFront && unread) markChatRead(chatId);
  }, [chatId, foreground, inFront, unread, lastMessageSeq]);
}
