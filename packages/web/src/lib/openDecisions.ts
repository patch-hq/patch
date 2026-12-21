// Every open decision card across chats, oldest first (spec/14 § Decision cards):
// the deck the Waiting view and the Inbox both draw.

import { useMemo } from 'react';
import { useChatRows } from '@patch/client';
import { deriveChatTitle } from './chatTitle.js';
import type { DeckEntry } from '../components/DecisionCards.js';

export function useOpenDecisions(): DeckEntry[] {
  const chats = useChatRows();
  return useMemo<DeckEntry[]>(
    () =>
      Object.values(chats)
        .filter((c) => c.status === 'active')
        .flatMap((c) =>
          (c.decisions ?? []).map((card) => ({
            chatId: c.chatId,
            card,
            chatName: deriveChatTitle(c.name ?? null),
          })),
        )
        .sort((a, b) => a.card.createdAt - b.card.createdAt),
    [chats],
  );
}
