import { AppState } from 'react-native';
import type { ConnectionPlatform } from '@patch/client';
import { TOO_OLD_RETRY_MS } from '@patch/client';
import { compareBuildVersions, errorCopy } from '@patch/wire';
import { wsUrl } from '../config';
import { mobileBuildInfo } from '../lib/buildInfo';
import { clearCredential, loadCredential } from '../lib/credential';
import { holdRefusalWhileCheckingLink } from '../lib/credentialLink';
import { updateTooOldClient } from '../lib/clientTooOld';
import { helloFrame } from '../lib/hello';
import { ensureDeviceKey, renewCredential } from '../lib/renewCredential';
import { usePresenceStore } from '../stores/presenceStore';
import { useUiStore } from '../stores/uiStore';

const checkForUpdate = (): void => {
  void updateTooOldClient().catch((e: unknown) =>
    console.error('ws update:', (e as Error).message),
  );
};

/** The refused credential is dropped (it can never work again), the app goes back to pairing with a reason, and a sign-out is said once on that screen. A device that never had one has nothing to drop. */
function sayUnauthenticated(reason: string, neverLinked: boolean): void {
  if (!neverLinked) clearCredential();
  usePresenceStore.getState().setAuthRejected(reason);
  usePresenceStore.getState().setConnection('unauthenticated');
  if (neverLinked)
    useUiStore.getState().pushError(errorCopy.title('notConnected'), { detail: reason });
}

export const mobileConnectionPlatform: ConnectionPlatform = {
  socketUrl: wsUrl,
  hello: helloFrame,
  credential: {
    load: loadCredential,
    renew: renewCredential,
    ensureDeviceKey,
    // A link being checked can be the cause: the server retires the old surface the moment the new credential says hello.
    refused(reason, { neverLinked }) {
      if (!holdRefusalWhileCheckingLink(() => sayUnauthenticated(reason, neverLinked)))
        sayUnauthenticated(reason, neverLinked);
    },
  },
  appActive: {
    isActive: () => AppState.currentState === 'active',
    subscribe(listener) {
      let active = AppState.currentState === 'active';
      const sub = AppState.addEventListener('change', (next) => {
        const now = next === 'active';
        if (now !== active) listener(now);
        active = now;
      });
      return () => sub.remove();
    },
  },
  surfaceNoun: 'phone',
  report: {
    error: (title, opts) => useUiStore.getState().pushError(title, opts),
    endCondition: (condition) => useUiStore.getState().endCondition(condition),
  },
  clientUpdate: {
    // Keep dialling, slowly: stopping left the phone Offline for good when the OTA was not yet published at the moment of the refusal.
    tooOld() {
      checkForUpdate();
      return { retryMs: TOO_OLD_RETRY_MS };
    },
    unreadable(error, type, serverVersion) {
      const mine = mobileBuildInfo().version;
      const order = compareBuildVersions(mine, serverVersion);
      const behind = order !== null && order < 0;
      if (behind) checkForUpdate();
      return {
        detail: behind
          ? `A ${type} message could not be read: this app (${mine}) is older than the server (${serverVersion}). Looking for an update.`
          : `A ${type} message could not be read: ${error.message}. The host that sent it is probably on a different version; it updates on its own.`,
      };
    },
    storeFailed(detail) {
      console.error(`[patch] wire: ${detail} — looking for an update`);
      checkForUpdate();
      useUiStore.getState().pushError(errorCopy.title('versionMismatch'), { detail });
    },
  },
};
