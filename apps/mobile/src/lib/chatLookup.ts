// A chat the app holds no row for (spec/15 § Chat detail — Unknown chat). The
// roster is the active and snoozed inbox only, so an archived, hidden or
// deleted chat opened from a push or a link is absent from it while still
// existing. The chat is fetched by id: finding it merges its row (and the chat
// opens as itself), a 404 is the only answer that means it is gone. Any other
// failure is reported as such, never as "not found".

import React from 'react';
import { api, ApiError } from '../api/rest';
import { useChatStore } from '../stores/chatStore';
import { toChatListRow } from './chatListRow';

export type ChatLookup =
  | { phase: 'found' }
  | { phase: 'looking' }
  | { phase: 'absent' }
  | { phase: 'failed'; message: string; retry: () => void };

export function useChatLookup(chatId: string): ChatLookup {
  const held = useChatStore((s) => s.chats[chatId] !== undefined);
  const [state, setState] = React.useState<
    { phase: 'looking' } | { phase: 'absent' } | { phase: 'failed'; message: string }
  >({ phase: 'looking' });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (held) return;
    let cancelled = false;
    setState({ phase: 'looking' });
    api
      .getChat(chatId)
      .then((c) => {
        if (cancelled) return;
        useChatStore.getState().mergeRows([toChatListRow(c)]);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setState({ phase: 'absent' });
        else setState({ phase: 'failed', message: (e as Error).message });
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, held, attempt]);
  const retry = React.useCallback(() => setAttempt((n) => n + 1), []);
  if (held) return { phase: 'found' };
  return state.phase === 'failed' ? { ...state, retry } : state;
}
