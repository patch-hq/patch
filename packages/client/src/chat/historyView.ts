import { useLoadView, type LoadView } from '../copy/loadView.js';
import { useChatStore } from './store.js';

/**
 * What a chat's first page of history shows: the transcript once it has entries or the server has
 * answered (an empty one is then empty), and until then loading, slow, waiting for the link, or refused.
 * The link coming back asks again by itself: the connection follows every chat the surface shows.
 */
export function useChatHistoryView(chatId: string): { view: LoadView; error: string | null } {
  const held = useChatStore(
    (s) => (s.timelines[chatId]?.length ?? 0) > 0 || s.answered[chatId] === true,
  );
  const pending = useChatStore((s) => s.replaying[chatId] === true);
  const error = useChatStore((s) => s.historyError[chatId] ?? null);
  return { view: useLoadView({ hasValue: held, pending, error }), error };
}
