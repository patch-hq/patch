// The requests a card makes of its own, which send no message (spec/09 § `patch_decide`): Dismiss, a tick, and Got it
// or Nothing to add with nothing typed. An answer with words goes through the composer's send instead.

import { acceptOffer, SETTLE_VERB } from '@patch/client';
import { errorCopy, offerAccepted, type DecisionAction, type DecisionView } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';

const say = (err: unknown, { action }: DecisionAction): void =>
  useUiStore.getState().pushError(errorCopy.failed(SETTLE_VERB[action]), {
    detail: err instanceof Error ? err : String(err),
  });

/** An offer's Turn on switches the feature on before it is answered. False, with the reason shown, when that failed. */
export async function acceptingOffer(card: DecisionView, action: DecisionAction): Promise<boolean> {
  if (!offerAccepted(card, action)) return true;
  try {
    await acceptOffer(card.offer!);
    return true;
  } catch (err) {
    say(err, action);
    return false;
  }
}

/** Settle `card` with `action`. False, with the reason shown, when it did not go. */
export async function settleCard(
  chatId: string,
  card: DecisionView,
  action: DecisionAction,
): Promise<boolean> {
  if (!(await acceptingOffer(card, action))) return false;
  try {
    await api.settleDecision(chatId, card.id, action);
    return true;
  } catch (err) {
    say(err, action);
    return false;
  }
}
