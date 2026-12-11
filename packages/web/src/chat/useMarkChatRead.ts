import { useEffect, useRef, useSyncExternalStore } from 'react';
import { isUnread } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { setChatsRead } from '../lib/chatReadMarks.js';

const onVisibility = (notify: () => void): (() => void) => {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
};
const isVisible = (): boolean => !document.hidden;

// A frame the Pad capture opened to photograph a screen is not the user reading the chat.
const capturing = (): boolean => new URLSearchParams(window.location.search).has('capture');

/**
 * Looking at a chat reads it (spec/14 § Mark-as-read): while it is on screen and the window is
 * visible, its newest unread agent message is marked read on the server, once per message.
 * The mark comes back as the chat's `chat.state`.
 */
export function useMarkChatRead(chatId: string): void {
  const visible = useSyncExternalStore(onVisibility, isVisible);
  const unreadSeq = useChatStore((s) => {
    const row = s.chats[chatId];
    return row && isUnread(row) ? row.lastMessageSeq! : null;
  });
  const asked = useRef<string | null>(null);

  useEffect(() => {
    if (!visible || unreadSeq === null || capturing()) return;
    const key = `${chatId}:${unreadSeq}`;
    if (asked.current === key) return;
    asked.current = key;
    void setChatsRead([chatId], true).then((done) => {
      if (!done && asked.current === key) asked.current = null;
    });
  }, [chatId, visible, unreadSeq]);
}
