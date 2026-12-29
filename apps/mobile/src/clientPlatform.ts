import { configureClient, setDeviceChecker, type KeyValueStorage } from '@patch/client';
import { refreshArtifactViewer } from './stores/artifactViewerStore';
import { apiUrl } from './config';
import { androidChecker, checkerLabel } from './lib/androidChecker';
import { phoneChatPersistence } from './lib/chatPersistence';
import { hasDeviceCheck } from './lib/nativeDeviceCheck';
import { store } from './lib/credential';
import { mobileCredentialPlatform, mobileRestPlatform } from './lib/restPlatform';
import { useActiveChatStore } from './stores/activeChatStore';
import { useUiStore } from './stores/uiStore';

const storage: KeyValueStorage = {
  getString: (key) => store().getString(key),
  set: (key, value) => store().set(key, value),
  remove: (key) => void store().remove(key),
  keys: (prefix) =>
    store()
      .getAllKeys()
      .filter((k) => k.startsWith(prefix)),
};

configureClient({
  storage,
  toast: {
    error: (title, opts) =>
      useUiStore.getState().pushError(title, {
        detail: opts?.detail,
        ...(opts?.action
          ? { action: opts.action }
          : opts?.retry
            ? { action: { label: 'Retry', run: opts.retry } }
            : {}),
      }),
    ok: (message) => useUiStore.getState().pushOk(message),
  },
  serverUrl: apiUrl,
  credential: mobileCredentialPlatform,
  rest: mobileRestPlatform,
  chats: {
    persistence: phoneChatPersistence,
    isShown: (chatId) => useActiveChatStore.getState().activeChatId === chatId,
    artifactRepublished: refreshArtifactViewer,
  },
});

setDeviceChecker(hasDeviceCheck() ? androidChecker : null, checkerLabel);
