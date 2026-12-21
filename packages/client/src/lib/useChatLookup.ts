import { useCallback, useEffect, useState } from 'react';
import { useChatStore } from '../chat/store.js';
import { rowFromServer } from './chatRows.js';
import { ApiError } from '../rest/request.js';
import { api } from '../rest/endpoints/index.js';

export type ChatLookup =
  | { phase: 'found' }
  | { phase: 'looking' }
  | { phase: 'absent'; retry: () => void }
  | { phase: 'failed'; message: string; retry: () => void };

/** What the last fetch concluded, and for which chat. */
type Answer = { chatId: string } & ({ phase: 'absent' } | { phase: 'failed'; message: string });

/**
 * A chat the roster holds no row for: the cold-start roster is the active inbox only, so an
 * archived, hidden or snoozed chat opened from a link, a push or a call is absent while still
 * existing. The chat is fetched by id and merged (so it opens as itself); a 404 is the only answer that means it is gone, and any other failure says so.
 * A null id looks nothing up.
 */
export function useChatLookup(chatId: string | null): ChatLookup {
  const held = useChatStore((s) => chatId !== null && s.chats[chatId] !== undefined);
  const [state, setState] = useState<Answer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const needed = chatId !== null && !held;
  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    setState(null);
    api
      .getChat(chatId)
      .then((c) => {
        if (cancelled) return;
        // A 200 that is not a chat row is a broken server; merging it would seed a row with no folder.
        if (typeof c?.chatId !== 'string' || typeof c?.folder !== 'string') {
          throw new Error(`malformed chat row: ${JSON.stringify(c)}`);
        }
        useChatStore.getState().mergeChats([rowFromServer(c)]);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) return setState({ chatId, phase: 'absent' });
        const message = (e as Error).message;
        console.error(`could not look up chat ${chatId}: ${message}`);
        setState({ chatId, phase: 'failed', message });
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, needed, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (held) return { phase: 'found' };
  if (!needed || state?.chatId !== chatId) return { phase: 'looking' };
  return state.phase === 'failed'
    ? { phase: 'failed', message: state.message, retry }
    : { phase: 'absent', retry };
}
