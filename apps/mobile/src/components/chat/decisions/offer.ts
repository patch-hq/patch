// Turning a feature on from an offer card (spec/09 § Offering a feature): the offer is accepted before the answer is
// sent, and a refused permission leaves the card unanswered.

import { errorCopy, offerAccepted, type DecisionView } from '@patch/wire';
import { acceptOffer } from '@patch/client';
import { ensurePermission } from '../../../lib/permissionGate';
import { useUiStore } from '../../../stores/uiStore';

/** Whether `picks` may go as the answer: true unless they accept an offer that could not be turned on. */
export async function offerAllows(card: DecisionView, picks: readonly string[]): Promise<boolean> {
  if (card.offer === undefined || !offerAccepted(card, { action: 'answer', picks: [...picks] })) {
    return true;
  }
  if (card.offer === 'agentCalls' && !(await ensurePermission('fullScreen'))) {
    useUiStore.getState().pushError(errorCopy.failed('permission'), {
      detail: new Error('Patch can’t ring this phone full screen, so agent calls stay off'),
    });
    return false;
  }
  await acceptOffer(card.offer);
  return true;
}
