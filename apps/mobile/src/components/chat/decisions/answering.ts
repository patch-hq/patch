// What the composer is answering while a card is open (spec/14 § Decision cards, spec/15 § Decision cards): the card
// up, with what the user has picked and edited on it, read from the deck.

import React from 'react';
import { decisionAnswer, type DecisionAnswerResult, type DecisionView } from '@patch/wire';
import {
  currentCard,
  deckOpen,
  formOf,
  shownCards,
  useDeckStore,
  useComposerDraftStore,
  useShownCards,
  type Deck,
} from '@patch/client';
import {
  NO_ATTACHMENTS,
  useComposerAttachmentStore,
} from '../../../stores/composerAttachmentStore';

export interface Answering {
  card: DecisionView;
  picks: readonly string[];
  /** The draft as the user edited it; undefined while it is as the agent wrote it. */
  draft: string | undefined;
  /** A form card's answers by question; undefined on any other card. */
  form: string[][] | undefined;
}

export const DRAFT_EMPTY = 'The draft is empty.';

const NO_PICKS: readonly string[] = [];

/** `card` as an answer in the making: what the deck holds of the user's picks and edits. */
export function answeringFor(deck: Deck | undefined, card: DecisionView): Answering {
  const edited = deck?.drafts[card.id];
  return {
    card,
    picks: deck?.picks[card.id] ?? NO_PICKS,
    draft: edited !== undefined && edited !== card.draft?.text ? edited : undefined,
    form: formOf(deck, card),
  };
}

/** The open card as an answer in the making, or null with the dock folded or no card shown. */
export function answeringOf(
  deck: Deck | undefined,
  shown: readonly DecisionView[],
): Answering | null {
  const card = currentCard(deck, shown);
  return !deckOpen(deck, shown) || card === undefined ? null : answeringFor(deck, card);
}

/** The answering as it stands now, for a send that must see what was picked a moment ago. */
export function answeringNow(chatId: string): Answering | null {
  return answeringOf(useDeckStore.getState().decks[chatId], shownCards(chatId));
}

/** The answering, kept up to date as the deck, the host and the outbox change. */
export function useAnswering(chatId: string): Answering | null {
  const deck = useDeckStore((s) => s.decks[chatId]);
  const shown = useShownCards(chatId);
  return React.useMemo(() => answeringOf(deck, shown), [deck, shown]);
}

/** Whether the chat's composer holds words or files, which an answer that sends nothing of them would leave behind. */
export function useComposerTyped(chatId: string): boolean {
  const words = useComposerDraftStore((s) => s.get(chatId).trim() !== '');
  const files = useComposerAttachmentStore((s) => (s.byKey[chatId] ?? NO_ATTACHMENTS).length > 0);
  return words || files;
}

/** `text` and `attached` sent as the answer, or why they cannot be. */
export function answerFor(a: Answering, text: string, attached: boolean): DecisionAnswerResult {
  if (a.draft !== undefined && a.draft.trim() === '') return { ok: false, problem: DRAFT_EMPTY };
  return decisionAnswer(a.card, {
    text,
    picks: a.picks,
    attached,
    ...(a.draft !== undefined ? { draft: a.draft } : {}),
    ...(a.form !== undefined ? { form: a.form } : {}),
  });
}
