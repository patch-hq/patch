// The requests that settle a card without a message: dismissing it, ticking an item, and `Got it` with nothing to say
// (spec/09 § `patch_decide`). A refusal is a toast, and the card stays up.

import { SETTLE_VERB, shownCards } from '@patch/client';
import { errorCopy, type DecisionAction, type DecisionView } from '@patch/wire';
import { api } from '../../../api/rest';
import { confirmDestructive } from '../../../lib/dialogs';
import { useUiStore } from '../../../stores/uiStore';

export async function settleCard(
  chatId: string,
  cardId: string,
  action: DecisionAction,
): Promise<boolean> {
  try {
    await api.settleDecision(chatId, cardId, action);
    return true;
  } catch (e) {
    useUiStore
      .getState()
      .pushError(errorCopy.failed(SETTLE_VERB[action.action]), { detail: e as Error });
    return false;
  }
}

/** Ask, then dismiss those of `cards` still open. A card that arrives while asking was not counted, so it stays. */
export function dismissAll(chatId: string, cards: readonly DecisionView[]): void {
  confirmDestructive({
    title: `Dismiss all ${cards.length}?`,
    message: 'The agent receives no response.',
    action: 'Dismiss all',
    onConfirm: () => {
      const open = new Set(shownCards(chatId).map((c) => c.id));
      for (const c of cards)
        if (open.has(c.id)) void settleCard(chatId, c.id, { action: 'dismiss' });
    },
  });
}
