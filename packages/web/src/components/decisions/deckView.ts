// What a chat's deck shows now, and what the composer answers: one reading of the deck store for the dock and the composer.

import { useMemo } from 'react';
import {
  currentCard,
  deckOpen,
  formOf,
  useDeckStore,
  useShownCards,
  type Deck,
} from '@patch/client';
import { decisionAnswer, type DecisionAnswerResult, type DecisionView } from '@patch/wire';

export interface DeckView {
  deck: Deck | undefined;
  /** The cards still to deal with, in order. */
  shown: readonly DecisionView[];
  /** The card up, open or folded; undefined with none. */
  card: DecisionView | undefined;
  open: boolean;
}

export function useDeckView(chatId: string): DeckView {
  const deck = useDeckStore((s) => s.decks[chatId]);
  const shown = useShownCards(chatId);
  return useMemo(
    () => ({ deck, shown, card: currentCard(deck, shown), open: deckOpen(deck, shown) }),
    [deck, shown],
  );
}

/** What the composer's Send answers: the open card with what was picked and edited on it. Undefined when folded. */
export interface Answering {
  card: DecisionView;
  picks: readonly string[];
  /** The draft as edited; absent while it is as posted. */
  draft?: string;
  /** A form card's answers so far. */
  form?: string[][];
}

export function useAnswering(chatId: string): Answering | undefined {
  const { deck, card, open } = useDeckView(chatId);
  if (!open || card === undefined) return undefined;
  const edited = deck?.drafts[card.id];
  const form = formOf(deck, card);
  return {
    card,
    picks: deck?.picks[card.id] ?? [],
    ...(edited !== undefined && edited !== card.draft?.text ? { draft: edited } : {}),
    ...(form !== undefined ? { form } : {}),
  };
}

/** Whether `text` and `attached` files answer the open card as it stands, and the message and `answers` they would send. */
export function answerFor(a: Answering, text: string, attached: boolean): DecisionAnswerResult {
  return decisionAnswer(a.card, {
    text,
    picks: a.picks,
    attached,
    ...(a.draft !== undefined ? { draft: a.draft } : {}),
    ...(a.form !== undefined ? { form: a.form } : {}),
  });
}

/** The composer's answer to a card, for the dock's buttons to press. */
export interface Answerer {
  /** Send the composer's words and files, with `picks` unless omitted, as the answer to card `cardId`. False when nothing was sent. */
  send(cardId: string, picks?: readonly string[]): boolean;
  /** Whether the composer holds words or files. */
  hasContent(): boolean;
}
