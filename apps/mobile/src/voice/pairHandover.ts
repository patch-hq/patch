// Patch Voice pairs with the code the phone app hands it (src/lib/voiceHandover.ts).

import { OWNER_KEY } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { loadCredential, store } from '../lib/credential';
import { confirmDestructive } from '../lib/dialogs';
import { pairWithCode } from '../lib/pairing';
import { onHandedCode } from '../lib/voiceHandover';
import { useUiStore } from '../stores/uiStore';

/** Pair with every code handed over, calling `onPaired` after each; returns what stops it. */
export function startPairHandover(onPaired: () => void): () => void {
  return onHandedCode((code) => {
    const pair = (): void =>
      void pairWithCode(code).then(onPaired, (e: Error) =>
        useUiStore.getState().pushError(errorCopy.title('pairingFailed'), { detail: e }),
      );
    // A signed-out phone still holds its account's unsent work (accountData.ts).
    if (loadCredential() === null && store().getString(OWNER_KEY) === undefined) return pair();
    confirmDestructive({
      title: 'Pair again?',
      message:
        'If this is a different account, everything of the current one on this phone is removed, including messages and recordings not sent yet.',
      action: 'Pair',
      onConfirm: pair,
    });
  });
}
