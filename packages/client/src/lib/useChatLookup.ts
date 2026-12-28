import { useChatStore } from '../chat/store.js';
import { useScreenLoad } from '../copy/screenLoad.js';
import type { LoadView } from '../copy/loadView.js';
import { rowFromServer } from './chatRows.js';
import { ApiError } from '../rest/request.js';
import { api } from '../rest/endpoints/index.js';

export type ChatLookup =
  | { phase: 'found' }
  | { phase: 'looking'; view: Exclude<LoadView, 'shown' | 'failed'>; retry: () => void }
  | { phase: 'absent'; retry: () => void }
  | { phase: 'failed'; message: string; retry: () => void };

/**
 * A chat the roster holds no row for: the cold-start roster is the active inbox only, so an
 * archived, hidden or snoozed chat opened from a link, a push or a call is absent while still
 * existing. The chat is fetched by id and merged (so it opens as itself); a 404 is the only answer that means it is gone, and any other failure says so.
 * While it is looking it says whether it is loading, slow or waiting for the link, and the link coming back asks again.
 * A null id looks nothing up.
 */
export function useChatLookup(chatId: string | null): ChatLookup {
  const held = useChatStore((s) => chatId !== null && s.chats[chatId] !== undefined);
  const { value, view, error, retry } = useScreenLoad<'merged' | 'gone'>(
    chatId !== null && !held ? chatId : null,
    async (signal) => {
      try {
        const c = await api.getChat(chatId!);
        // A 200 that is not a chat row is a broken server; merging it would seed a row with no folder.
        if (typeof c?.chatId !== 'string' || typeof c?.folder !== 'string') {
          throw new Error(`malformed chat row: ${JSON.stringify(c)}`);
        }
        // A screen that has left, or asked again, takes nothing from this answer.
        if (signal.aborted) return 'merged';
        useChatStore.getState().mergeChats([rowFromServer(c)]);
        return 'merged';
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return 'gone';
        if (!signal.aborted)
          console.error(`could not look up chat ${chatId}: ${(e as Error).message}`);
        throw e;
      }
    },
  );
  const again = (): void => void retry();
  if (held) return { phase: 'found' };
  if (value === 'gone') return { phase: 'absent', retry: again };
  if (view === 'failed') return { phase: 'failed', message: error as string, retry: again };
  return {
    phase: 'looking', // `shown` is a merged chat, which the roster holds: answered above.
    view: view as Exclude<typeof view, 'shown' | 'failed'>,
    retry: again,
  };
}
