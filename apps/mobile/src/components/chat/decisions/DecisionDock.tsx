// The chat's open decision cards (spec/09 § `patch_decide`, spec/14 § Decision cards): one dock above the composer,
// folded to a line or open on one card. Where the user types is the composer, which answers the card that is open.

import React from 'react';
import { currentCard, useDeckStore, useShownCards } from '@patch/client';
import type { DecisionView } from '@patch/wire';
import { answeringNow, answeringOf, useComposerTyped } from './answering';
import { DecisionCardView } from './DecisionCardView';
import { DecisionFold } from './DecisionFold';
import { offerAllows } from './offer';

export function DecisionDock({
  chatId,
  submit,
}: {
  chatId: string;
  /** Send what the composer holds as the answer to the open card. */
  submit: () => void;
}): React.ReactElement | null {
  const shown = useShownCards(chatId);
  const deck = useDeckStore((s) => s.decks[chatId]);
  const card = currentCard(deck, shown);
  const answering = React.useMemo(() => answeringOf(deck, shown), [deck, shown]);
  const typed = useComposerTyped(chatId);
  if (card === undefined) return null;
  if (answering === null) return <DecisionFold chatId={chatId} card={card} count={shown.length} />;
  const answer = async (answered: DecisionView, picks?: string[]): Promise<void> => {
    if (!(await offerAllows(answered, picks ?? answering.picks))) return;
    // A second tap that lands after the first answer has taken the card away is not for the next one.
    if (answeringNow(chatId)?.card.id !== answered.id) return;
    if (picks) useDeckStore.getState().setPicks(chatId, answered.id, picks);
    submit();
  };
  return (
    <DecisionCardView
      key={card.id}
      chatId={chatId}
      answering={answering}
      shown={shown}
      typed={typed}
      onAnswer={(c, picks) => void answer(c, picks)}
    />
  );
}
