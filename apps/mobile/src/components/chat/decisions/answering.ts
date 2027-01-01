// What the composer answers while the dock is open (spec/14 § Requests, § Decision cards): the decision card up, with
// what the user has picked and edited on it, or the request it denies.

import type { DecisionView } from '@patch/wire';
import {
  deckOpen,
  dockEntries,
  formOf,
  shownCards,
  useDeckStore,
  useComposerDraftStore,
  type CardAnswering,
  type Deck,
} from '@patch/client';
import {
  NO_ATTACHMENTS,
  useComposerAttachmentStore,
} from '../../../stores/composerAttachmentStore';

export const DRAFT_EMPTY = 'The draft is empty.';

const NO_PICKS: readonly string[] = [];

/** `card` as an answer in the making: what the deck holds of the user's picks and edits. */
export function answeringFor(deck: Deck | undefined, card: DecisionView): CardAnswering {
  const edited = deck?.drafts[card.id];
  const form = formOf(deck, card);
  return {
    card,
    picks: deck?.picks[card.id] ?? NO_PICKS,
    ...(edited !== undefined && edited !== card.draft?.text ? { draft: edited } : {}),
    ...(form !== undefined ? { form } : {}),
  };
}

/** The answering as it stands now, for a send that must see what was picked a moment ago. */
export function answeringNow(chatId: string): CardAnswering | null {
  const deck = useDeckStore.getState().decks[chatId];
  const entries = dockEntries(chatId);
  const up = entries.find((e) => e.id === deck?.currentId) ?? entries[0];
  const card = shownCards(chatId).find((c) => c.id === up?.id);
  return deckOpen(deck, entries) && card !== undefined ? answeringFor(deck, card) : null;
}

/** Whether the chat's composer holds words or files, which an answer that sends nothing of them would leave behind. */
export function useComposerTyped(chatId: string): boolean {
  const words = useComposerDraftStore((s) => s.get(chatId).trim() !== '');
  const files = useComposerAttachmentStore((s) => (s.byKey[chatId] ?? NO_ATTACHMENTS).length > 0);
  return words || files;
}
