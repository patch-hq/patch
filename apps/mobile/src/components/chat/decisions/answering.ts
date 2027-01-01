// What the composer answers while the dock is open (spec/14 § Requests, § Decision cards): the decision card up, with
// what the user has picked and edited on it, or the request it denies.

import React from 'react';
import { decisionAnswer, type DecisionAnswerResult, type DecisionView } from '@patch/wire';
import {
  deckOpen,
  dockEntries,
  formOf,
  shownCards,
  useDeckStore,
  useComposerDraftStore,
  useDock,
  type Deck,
  type Dock,
  type OpenRequest,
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

/** The open decision card as an answer in the making, or null with the dock folded or another item up. */
export function answeringOf(dock: Pick<Dock, 'deck' | 'current' | 'open'>): Answering | null {
  const { deck, current, open } = dock;
  return open && current?.kind === 'decision' ? answeringFor(deck, current.card) : null;
}

/** The request the composer's Send denies: the open one, whose reason the composer holds. */
export function denyingOf(dock: Pick<Dock, 'current' | 'open'>): OpenRequest | null {
  return dock.open && dock.current?.kind === 'request' ? dock.current.request : null;
}

/** The answering as it stands now, for a send that must see what was picked a moment ago. */
export function answeringNow(chatId: string): Answering | null {
  const deck = useDeckStore.getState().decks[chatId];
  const entries = dockEntries(chatId);
  const up = entries.find((e) => e.id === deck?.currentId) ?? entries[0];
  const card = shownCards(chatId).find((c) => c.id === up?.id);
  return deckOpen(deck, entries) && card !== undefined ? answeringFor(deck, card) : null;
}

/** The answering, kept up to date as the deck, the host and the outbox change. */
export function useAnswering(chatId: string): Answering | null {
  const dock = useDock(chatId);
  return React.useMemo(() => answeringOf(dock), [dock]);
}

/** The request the composer denies, kept up to date. */
export function useDenying(chatId: string, branchId?: string): OpenRequest | null {
  const dock = useDock(chatId, branchId);
  return React.useMemo(() => denyingOf(dock), [dock]);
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
