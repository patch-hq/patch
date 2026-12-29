// The requests a card makes of its own, which send no message (spec/09 § `patch_decide`): Dismiss, a tick, and Got it
// or Nothing to add with nothing typed. An answer with words goes through the composer's send instead.

import { acceptOffer, SETTLE_VERB, shownCards } from '@patch/client';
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

/** Ask, then dismiss those of `cards` still open. A card that arrives while asking was not counted, so it stays. */
export async function dismissAll(chatId: string, cards: readonly DecisionView[]): Promise<void> {
  const confirmed = await useUiStore.getState().confirm({
    title: `Dismiss all ${cards.length}?`,
    message: 'The agent receives no response.',
    confirmLabel: 'Dismiss all',
    danger: true,
  });
  if (!confirmed) return;
  const open = new Set(shownCards(chatId).map((c) => c.id));
  await Promise.all(
    cards.filter((c) => open.has(c.id)).map((c) => settleCard(chatId, c, { action: 'dismiss' })),
  );
}
