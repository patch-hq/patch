// What a chat's dock lists (spec/14 § Requests, § Decision cards): its waiting requests, oldest first, then its decision
// cards. The deck remembers where the person is standing among them and whether the dock is open.

import { useMemo } from 'react';
import type { DecisionView } from '@patch/wire';
import { useChatStore } from '../chat/store.js';
import { useOpenRequests, type OpenRequest } from '../permissions/openRequest.js';
import { requestCard } from '@patch/wire';
import { shownCards, useShownCards } from './answer.js';
import { deckOpen, useDeckStore, type Deck, type DockEntry } from './deck.js';

export type DockItem =
  | { kind: 'request'; id: string; request: OpenRequest }
  | { kind: 'decision'; id: string; card: DecisionView };

/** A side thread has a deck of its own, beside its chat's. */
export const dockKey = (chatId: string, branchId?: string): string =>
  branchId === undefined ? chatId : `${chatId}::${branchId}`;

/** What the dock lists now, by id, for the deck to keep its place among. */
export function dockEntries(chatId: string, branchId?: string): DockEntry[] {
  const { chats, sideThreadPermissions } = useChatStore.getState();
  const held =
    branchId === undefined
      ? chats[chatId]?.pendingPermissions
      : sideThreadPermissions[dockKey(chatId, branchId)];
  return [
    ...(held ?? []).filter((p) => requestCard(p) !== 'question').map((p) => ({ id: p.requestId })),
    ...(branchId === undefined ? shownCards(chatId) : []),
  ];
}

export interface Dock {
  deck: Deck | undefined;
  items: readonly DockItem[];
  /** The item up, open or folded; undefined with none. */
  current: DockItem | undefined;
  open: boolean;
}

export function useDock(chatId: string, branchId?: string): Dock {
  const key = dockKey(chatId, branchId);
  const deck = useDeckStore((s) => s.decks[key]);
  const requests = useOpenRequests(chatId, branchId);
  const cards = useShownCards(branchId === undefined ? chatId : '');
  return useMemo(() => {
    const items: DockItem[] = [
      ...requests.map((request) => ({ kind: 'request' as const, id: request.requestId, request })),
      ...cards.map((card) => ({ kind: 'decision' as const, id: card.id, card })),
    ];
    const current = items.find((i) => i.id === deck?.currentId) ?? items[0];
    return { deck, items, current, open: deckOpen(deck, items) };
  }, [deck, requests, cards]);
}
