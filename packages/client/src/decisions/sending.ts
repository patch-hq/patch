// What a surface's Send does with the card that is up: deny a request with the words typed, answer a decision card,
// or send an ordinary message. One reading of the dock for the composer and the dock's own buttons, on every surface.

import { decisionAnswer, type DecisionAnswerResult, type DecisionView } from '@patch/wire';
import { answerRequest } from '../permissions/answerRequest.js';
import { pressCounts, type OpenRequest } from '../permissions/openRequest.js';
import { formOf } from './deck.js';
import { useDock } from './dock.js';

/** The composer's answer to a card, for the dock's buttons to press. */
export interface Answerer {
  /** Send the composer's words and files, with `picks` unless omitted, as the answer to card `cardId`. False when nothing was sent. */
  send(cardId: string, picks?: readonly string[]): boolean;
  /** Deny request `requestId` with the words the composer holds as the reason, and clear them. */
  deny(requestId: string): void;
  /** Whether the composer holds words or files. */
  hasContent(): boolean;
}

/** What the composer's Send answers: the open decision card with what was picked and edited on it. */
export interface CardAnswering {
  card: DecisionView;
  picks: readonly string[];
  /** The draft as edited; absent while it is as posted. */
  draft?: string;
  /** A form card's answers so far. */
  form?: string[][];
}

/** The decision card Send answers: the open one. Undefined when the dock is folded or shows a request. */
export function useAnswering(chatId: string): CardAnswering | undefined {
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

/** The request Send denies: the open one, whose reason the composer holds. Undefined when folded. */
export function useDenying(chatId: string, branchId?: string): OpenRequest | undefined {
  const { current, open } = useDock(chatId, branchId);
  return open && current?.kind === 'request' && !current.request.folderTrust
    ? current.request
    : undefined;
}

/** Whether `text` and `attached` files answer the open card as it stands, and the message and `answers` they would send. */
export function cardAnswerFor(
  a: CardAnswering,
  text: string,
  attached: boolean,
): DecisionAnswerResult {
  return decisionAnswer(a.card, {
    text,
    picks: a.picks,
    attached,
    ...(a.draft !== undefined ? { draft: a.draft } : {}),
    ...(a.form !== undefined ? { form: a.form } : {}),
  });
}

/**
 * Deny `request` with `text` as the reason. False when nothing was sent: the card has not been shown long enough for a
 * press to count. The caller clears its box when this is true.
 */
export function denyWithWords(request: OpenRequest, text: string): boolean {
  if (!pressCounts(request.requestId)) return false;
  const reason = text.trim();
  void answerRequest(request, { allow: false, ...(reason ? { reason } : {}) });
  return true;
}

export type SendPlan =
  | { kind: 'deny'; request: OpenRequest; ok: boolean; problem?: string }
  | ({ kind: 'answer'; answering: CardAnswering } & DecisionAnswerResult)
  | { kind: 'message'; ok: boolean };

/** What Send does now, and whether it can: the request that is up takes words only; a decision card its own answer. */
export function sendPlan(
  up: { denying?: OpenRequest | undefined; answering?: CardAnswering | undefined },
  text: string,
  attached: boolean,
): SendPlan {
  if (up.denying) {
    return attached
      ? { kind: 'deny', request: up.denying, ok: false, problem: 'A reason is words only.' }
      : { kind: 'deny', request: up.denying, ok: text.trim() !== '' };
  }
  if (up.answering) {
    return {
      kind: 'answer',
      answering: up.answering,
      ...cardAnswerFor(up.answering, text, attached),
    };
  }
  return { kind: 'message', ok: text.trim() !== '' || attached };
}
