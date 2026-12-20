import { configureClient } from '@patch/client';
import { refreshArtifactViewer } from './stores/artifactViewerStore';
import { apiUrl } from './config';
import { phoneChatPersistence } from './lib/chatPersistence';
import { store } from './lib/credential';
import { useActiveChatStore } from './stores/activeChatStore';
import { useUiStore } from './stores/uiStore';

configureClient({
  storage: {
    getString: (key) => store().getString(key),
    set: (key, value) => store().set(key, value),
    remove: (key) => void store().remove(key),
    keys: (prefix) =>
      store()
        .getAllKeys()
        .filter((k) => k.startsWith(prefix)),
  },
  toast: {
    error: (title, opts) =>
      useUiStore.getState().pushError(title, {
        detail: opts?.detail,
        ...(opts?.retry ? { action: { label: 'Retry', run: opts.retry } } : {}),
      }),
    ok: (message) => useUiStore.getState().pushOk(message),
  },
  serverUrl: apiUrl,
  chats: {
    persistence: phoneChatPersistence,
    isShown: (chatId) => useActiveChatStore.getState().activeChatId === chatId,
    artifactRepublished: (url) => refreshArtifactViewer(apiUrl(url)),
  },
});
