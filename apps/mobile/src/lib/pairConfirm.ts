// The question asked before a `patch://pair` link pairs this phone. This is the
// seam for an enrolment confirmation screen: whatever replaces the dialog keeps
// the contract that only an explicit yes reaches `openCredentialLink`.

import { Alert } from 'react-native';
import { errorCopy } from '@patch/wire';
import { bootstrap, teardown } from './bootstrap';
import { openCredentialLink } from './credentialLink';
import { useUiStore } from '../stores/uiStore';

/** Start the app again on the credential a link just paired it with. */
function startOnNewPairing(): void {
  teardown();
  void bootstrap().catch((e: Error) =>
    useUiStore.getState().pushError(errorCopy.title('connectionSetupFailed'), { detail: e }),
  );
}

export function confirmPairing(link: string, server: string | null): void {
  Alert.alert(
    'Use this pairing link?',
    server === null
      ? 'A link wants to pair this phone with the server it already uses.'
      : `A link wants to pair this phone with ${server}.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Pair', onPress: () => void openCredentialLink(link, startOnNewPairing) },
    ],
  );
}
