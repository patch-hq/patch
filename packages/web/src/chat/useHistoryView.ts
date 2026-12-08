import { useCallback, useSyncExternalStore } from 'react';
import { getActiveWs } from '../api/ws.js';

const NOTHING = 0;
const OLDER = 1;
const LOADING = 2;

/** Whether older history remains above what a chat holds, and whether a page of it is on its way. */
export function useHistoryView(chatId: string): { hasOlder: boolean; loadingEarlier: boolean } {
  const ledger = getActiveWs()?.history;
  const subscribe = useCallback(
    (listener: () => void) => ledger?.subscribe(listener) ?? (() => undefined),
    [ledger],
  );
  const state = useSyncExternalStore(subscribe, () =>
    !ledger?.hasOlder(chatId) ? NOTHING : ledger.loadingEarlier(chatId) ? OLDER | LOADING : OLDER,
  );
  return { hasOlder: (state & OLDER) !== 0, loadingEarlier: (state & LOADING) !== 0 };
}
