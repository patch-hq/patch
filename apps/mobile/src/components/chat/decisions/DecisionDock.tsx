// A chat's open requests and decision cards (spec/09 § `patch_decide`, spec/14 § Requests, § Decision cards): one dock
// above the composer, folded to a line or open on one card. Where the user types is the composer: it answers the
// decision card that is open, and denies the request.

import React from 'react';
import { dockKey, useDeckStore, useDock } from '@patch/client';
import type { DecisionView } from '@patch/wire';
import { answeringFor, answeringNow, useComposerTyped } from './answering';
import { DecisionCardView } from './DecisionCardView';
import { DecisionFold } from './DecisionFold';
import { offerAllows } from './offer';
import { RequestCard } from './RequestCard';

export function DecisionDock({
  chatId,
  branchId,
  submit,
}: {
  chatId: string;
  /** A side thread has a dock of its own. */
  branchId?: string;
  /** Send what the composer holds: the answer to the open decision card, or the reason for denying the request. */
  submit: () => void;
}): React.ReactElement | null {
  const { deck, items, current, open } = useDock(chatId, branchId);
  const typed = useComposerTyped(chatId);
  if (current === undefined) return null;
  const key = dockKey(chatId, branchId);
  if (!open) return <DecisionFold deckKey={key} item={current} count={items.length} />;
  if (current.kind === 'request')
    return (
      <RequestCard
        key={current.id}
        chatId={chatId}
        deckKey={key}
        item={current}
        items={items}
        deny={submit}
      />
    );
  const answering = answeringFor(deck, current.card);
  const answer = async (answered: DecisionView, picks?: string[]): Promise<void> => {
    if (!(await offerAllows(answered, picks ?? answering.picks))) return;
    // A second tap that lands after the first answer has taken the card away is not for the next one.
    if (answeringNow(chatId)?.card.id !== answered.id) return;
    if (picks) useDeckStore.getState().setPicks(chatId, answered.id, picks);
    submit();
  };
  return (
    <DecisionCardView
      key={current.id}
      chatId={chatId}
      answering={answering}
      items={items}
      typed={typed}
      onAnswer={(c, picks) => void answer(c, picks)}
    />
  );
}
