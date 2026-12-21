import { AppState } from 'react-native';
import type { ConnectionPlatform } from '@patch/client';
import { TOO_OLD_RETRY_MS } from '@patch/client';
import { compareBuildVersions, errorCopy } from '@patch/wire';
import { wsUrl } from '../config';
import { mobileBuildInfo } from '../lib/buildInfo';
import { updateTooOldClient } from '../lib/clientTooOld';
import { helloFrame } from '../lib/hello';
import { useUiStore } from '../stores/uiStore';

const checkForUpdate = (): void => {
  void updateTooOldClient().catch((e: unknown) =>
    console.error('ws update:', (e as Error).message),
  );
};

export const mobileConnectionPlatform: ConnectionPlatform = {
  socketUrl: wsUrl,
  hello: helloFrame,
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
