// Every link the system hands the app passes through here before a screen is
// chosen. A credential link pairs, then opens the app's start, which reads
// the credential it just saved; any other link goes on as it came.

import { errorCopy } from '@patch/wire';
import { acceptCredentialLink } from '../src/lib/credentialLink';
import { bootstrap, teardown } from '../src/lib/bootstrap';
import { useUiStore } from '../src/stores/uiStore';

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  if (!acceptCredentialLink(path)) return path;
  // A running app was started on whatever it held before; start it again on this.
  if (!initial) {
    teardown();
    void bootstrap().catch((e: Error) =>
      useUiStore
        .getState()
        .pushError(errorCopy.title('connectionSetupFailed'), { detail: e.message }),
    );
  }
  return '/';
}
