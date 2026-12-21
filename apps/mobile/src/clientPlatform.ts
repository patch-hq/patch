import { configureClient, type KeyValueStorage } from '@patch/client';
import { refreshArtifactViewer } from './stores/artifactViewerStore';
import { apiUrl } from './config';
import { phoneChatPersistence } from './lib/chatPersistence';
import { store } from './lib/credential';
import { mobileCredentialPlatform, mobileRestPlatform } from './lib/restPlatform';
import { migrateLegacyNewChatDraft } from './lib/legacyDrafts';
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

migrateLegacyNewChatDraft(storage);

configureClient({
  storage,
  toast: {
    error: (title, opts) =>
      useUiStore.getState().pushError(title, {
        detail: opts?.detail,
        ...(opts?.retry ? { action: { label: 'Retry', run: opts.retry } } : {}),
      }),
    ok: (message) => useUiStore.getState().pushOk(message),
  },
  serverUrl: apiUrl,
  credential: mobileCredentialPlatform,
  rest: mobileRestPlatform,
  chats: {
    persistence: phoneChatPersistence,
    isShown: (chatId) => useActiveChatStore.getState().activeChatId === chatId,
    artifactRepublished: (url) => refreshArtifactViewer(apiUrl(url)),
  },
});
