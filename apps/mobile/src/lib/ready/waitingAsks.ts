// What each chat waiting on the user is asking, as the server words it
// (`GET /api/chats/asks`): the roster says that a chat waits, not for what.
// Asked again only when a waiting chat has changed.

import type { WaitingAsk } from '@patch/wire';
import { deriveBadge, errorCopy } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { api } from '../../api/rest';
import { useUiStore } from '../../stores/uiStore';

let askedFor = '';
let asks: ReadonlyMap<string, WaitingAsk> = new Map();

export const waitingAsks = (): ReadonlyMap<string, WaitingAsk> => asks;

/** Bring the asks up to date with `rows`; true when they were read again. */
export async function refreshWaitingAsks(rows: readonly ChatRow[]): Promise<boolean> {
  const waiting = rows.filter((r) => deriveBadge(r) === 'permission');
  const key = waiting.map((r) => `${r.chatId}:${r.lastUpdated}`).join(' ');
  if (key === askedFor) return false;
  askedFor = key;
  if (waiting.length === 0) {
    asks = new Map();
    return true;
  }
  try {
    const answer = await api.getWaitingAsks();
    if (askedFor !== key) return false; // a newer read is on its way
    asks = new Map(answer.asks.map((a) => [a.chatId, a]));
    return true;
  } catch (e) {
    askedFor = '';
    asks = new Map();
    useUiStore.getState().pushError(errorCopy.title('waitingAsksFailed'), { detail: e as Error });
    return false;
  }
}

/** Test seam. */
export function _resetWaitingAsks(): void {
  askedFor = '';
  asks = new Map();
}
