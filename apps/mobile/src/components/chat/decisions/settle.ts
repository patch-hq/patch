// The requests that settle a card without a message: dismissing it, ticking an item, and `Got it` with nothing to say
// (spec/09 § `patch_decide`). A refusal is a toast, and the card stays up.

import { errorCopy, type DecisionAction } from '@patch/wire';
import { api } from '../../../api/rest';
import { useUiStore } from '../../../stores/uiStore';

const VERB = { tick: 'update', dismiss: 'remove', answer: 'send' } as const;

export async function settleCard(
  chatId: string,
  cardId: string,
  action: DecisionAction,
): Promise<boolean> {
  try {
    await api.settleDecision(chatId, cardId, action);
    return true;
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.failed(VERB[action.action]), { detail: e as Error });
    return false;
  }
}
