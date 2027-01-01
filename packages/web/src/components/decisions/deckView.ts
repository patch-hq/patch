// What a chat's dock shows now, and what the composer answers: one reading of the dock for the dock and the composer.

import { formOf, useDock, type OpenRequest } from '@patch/client';
import { decisionAnswer, type DecisionAnswerResult, type DecisionView } from '@patch/wire';

/** What the composer's Send answers: the open decision card with what was picked and edited on it. Undefined when folded. */
export interface Answering {
  card: DecisionView;
  picks: readonly string[];
  /** The draft as edited; absent while it is as posted. */
  draft?: string;
  /** A form card's answers so far. */
  form?: string[][];
}

export function useAnswering(chatId: string): Answering | undefined {
  const { deck, current, open } = useDock(chatId);
  if (!open || current?.kind !== 'decision') return undefined;
  const { card } = current;
  const edited = deck?.drafts[card.id];
  const form = formOf(deck, card);
  return {
    card,
    picks: deck?.picks[card.id] ?? [],
    ...(edited !== undefined && edited !== card.draft?.text ? { draft: edited } : {}),
    ...(form !== undefined ? { form } : {}),
  };
}

/** The request the composer's Send denies: the open one, whose reason the composer holds. Undefined when folded. */
export function useDenying(chatId: string, branchId?: string): OpenRequest | undefined {
  const { current, open } = useDock(chatId, branchId);
  return open && current?.kind === 'request' ? current.request : undefined;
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
  /** Deny request `requestId` with the words the composer holds as the reason, and clear them. */
  deny(requestId: string): void;
  /** Whether the composer holds words or files. */
  hasContent(): boolean;
}
