// The name a call-in-progress strip shows for the call's chat (spec/07 § A call can
// move between devices). The roster leaves out archived, hidden and snoozed chats,
// so a call that switched to one has no row here: it is fetched by id and merged,
// and until it lands the strip names no chat rather than a wrong one.

import { useEffect } from 'react';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { callChatName } from './chatTitle.js';
import { rowFromSummary } from './chatRow.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';

export function useCallChatName(chatId: string | null): string | null {
  const hydrated = useChatStore((s) => s.hydrated);
  const row = useChatStore((s) => (chatId === null ? undefined : s.chats[chatId]));
  const special = chatId === SPECIAL_THREAD_IDS.manager;
  const needsFetch = chatId !== null && hydrated && row === undefined && !special;
  useEffect(() => {
    if (!needsFetch) return;
    let cancelled = false;
    api
      .getChat(chatId)
      .then((c) => {
        if (!cancelled) useChatStore.getState().mergeChats([rowFromSummary(c)]);
      })
      .catch((e: Error) =>
        console.error(`call strip: could not look up chat ${chatId}:`, e.message),
      );
    return () => {
      cancelled = true;
    };
  }, [needsFetch, chatId]);
  if (chatId === null) return null;
  if (special) return callChatName(chatId, null);
  return row === undefined ? null : callChatName(chatId, row.name);
}
