// The deck: where a chat's decision cards stand on this surface (spec/14 § Decision cards). Which card is up,
// whether the dock is open, and what the user has picked or edited on each card but not yet sent. It lives in
// memory for the account and is never sent anywhere.

import type { DecisionView } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';

/** Whatever the dock lists: a request or a decision card. The deck keeps only where it stands, by id. */
export interface DockEntry {
  id: string;
}

export interface Deck {
  /** The dock shows the card; folded it is one line. */
  open: boolean;
  /** The card up, or null with none. */
  currentId: string | null;
  /** The cards as last shown, in order, so a card that leaves is replaced by the one that stood after it. */
  order: string[];
  picks: Record<string, string[]>;
  /** A draft as the user has edited it, by card. */
  drafts: Record<string, string>;
  /** A form card's answers so far, one per question, by card. */
  forms: Record<string, string[][]>;
}

/** The deck of a chat that has none: shared and never changed, so a change that leaves a chat as it is makes no deck for it. */
const NONE: Deck = { open: false, currentId: null, order: [], picks: {}, drafts: {}, forms: {} };

const only = <T>(by: Record<string, T>, ids: readonly string[]): Record<string, T> =>
  Object.fromEntries(ids.flatMap((id) => (id in by ? [[id, by[id]!]] : [])));

/** A form card's answers as they stand, one per question, blank where none is given yet; undefined for any other card. */
export function formOf(deck: Deck | undefined, card: DecisionView): string[][] | undefined {
  const given = deck?.forms[card.id];
  return card.kind === 'form' ? (card.questions ?? []).map((_, i) => given?.[i] ?? []) : undefined;
}

/** Whether the card up was named by a link and has never been among the cards shown: one already settled. */
const neverShown = (deck: Deck): boolean =>
  deck.currentId !== null && !deck.order.includes(deck.currentId);

/** Whether the dock is open on one of `shown`. A link to a card already settled opens the chat, not another card. */
export function deckOpen(deck: Deck | undefined, shown: readonly DockEntry[]): boolean {
  if (deck?.open !== true || shown.length === 0) return false;
  return shown.some((c) => c.id === deck.currentId) || !neverShown(deck);
}

/**
 * The deck once `shown` is what there is to show. The card up stays up while it is shown; when it is gone the card that took
 * its place is up, in a dock that stays open only if `staysOpen`.
 */
function moved(deck: Deck, shown: readonly DockEntry[], staysOpen: boolean): Deck {
  const ids = shown.map((c) => c.id);
  const standing = deck.currentId === null ? ids.length === 0 : ids.includes(deck.currentId);
  if (standing && ids.length === deck.order.length && ids.every((id, i) => id === deck.order[i])) {
    return deck;
  }
  const base = {
    ...deck,
    order: ids,
    picks: only(deck.picks, ids),
    drafts: only(deck.drafts, ids),
    forms: only(deck.forms, ids),
  };
  if (deck.currentId !== null && ids.includes(deck.currentId)) return base;
  const stood = deck.currentId === null ? 0 : Math.max(0, deck.order.indexOf(deck.currentId));
  const currentId = ids[Math.min(stood, ids.length - 1)] ?? null;
  return { ...base, currentId, open: deck.open && ids.length > 0 && staysOpen };
}

interface DeckStore {
  decks: Record<string, Deck>;
  fold(chatId: string): void;
  /** Open the dock on this card. */
  openCard(chatId: string, cardId: string): void;
  /** Up (-1) or down (+1) the shown cards; the ends stay put. */
  step(chatId: string, shown: readonly DockEntry[], by: -1 | 1): void;
  setPicks(chatId: string, cardId: string, picks: string[]): void;
  setDraft(chatId: string, cardId: string, text: string): void;
  /** Question `index` of form card `cardId` now has `answer`. */
  setFormAnswer(chatId: string, cardId: string, index: number, answer: string[]): void;
  /** A `chat.state` arrived and the shown cards are now `shown`. */
  received(chatId: string, shown: readonly DockEntry[], composerHasWords: boolean): void;
  /** An answer was just sent: on to the next shown card. */
  answered(chatId: string, shown: readonly DockEntry[]): void;
  /** A request arrived: the dock opens on it, unless words are typed, which it must not take over. */
  arrived(chatId: string, id: string, shown: readonly DockEntry[], composerHasWords: boolean): void;
}

export const useDeckStore = createAccountStore<DeckStore>((set, get) => {
  const edit = (chatId: string, change: (deck: Deck) => Deck): void =>
    set((s) => {
      const deck = s.decks[chatId] ?? NONE;
      const next = change(deck);
      return next === deck ? s : { decks: { ...s.decks, [chatId]: next } };
    });
  return {
    decks: {},
    fold: (chatId) => edit(chatId, (d) => ({ ...d, open: false })),
    openCard: (chatId, cardId) => edit(chatId, (d) => ({ ...d, open: true, currentId: cardId })),
    step(chatId, shown, by) {
      const { currentId } = get().decks[chatId] ?? NONE;
      const at = shown.findIndex((c) => c.id === currentId);
      const next = shown[Math.min(shown.length - 1, Math.max(0, at + by))];
      if (next !== undefined) edit(chatId, (d) => ({ ...d, currentId: next.id }));
    },
    setPicks: (chatId, cardId, picks) =>
      edit(chatId, (d) => ({ ...d, picks: { ...d.picks, [cardId]: picks } })),
    setDraft: (chatId, cardId, text) =>
      edit(chatId, (d) => ({ ...d, drafts: { ...d.drafts, [cardId]: text } })),
    setFormAnswer: (chatId, cardId, index, answer) =>
      edit(chatId, (d) => {
        const was = d.forms[cardId] ?? [];
        const form = Array.from({ length: Math.max(was.length, index + 1) }, (_, i) =>
          i === index ? answer : (was[i] ?? []),
        );
        return { ...d, forms: { ...d.forms, [cardId]: form } };
      }),
    // Words typed for one card must never answer another, so with words in the composer the dock folds as its card goes.
    received: (chatId, shown, composerHasWords) =>
      edit(chatId, (d) => moved(d, shown, !composerHasWords && !neverShown(d))),
    arrived: (chatId, id, shown, composerHasWords) =>
      edit(chatId, (d) => {
        const next = moved(d, shown, !composerHasWords);
        return composerHasWords ? { ...next, open: false } : { ...next, open: true, currentId: id };
      }),
    answered: (chatId, shown) => edit(chatId, (d) => moved(d, shown, true)),
  };
});
