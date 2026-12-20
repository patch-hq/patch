import { configureClient, configureDelivery } from '@patch/client';
import { webOutboxPlatform } from './lib/outbox.js';
import { getActiveWs } from './api/ws.js';
import { refreshArtifact } from './lib/artifactRefresh.js';
import { webChatPersistence } from './lib/chatPersistence.js';
import { serverUrl } from './lib/serverOrigin.js';
import { visibleChatIds } from './model/select.js';
import { useLayoutStore } from './stores/layoutStore.js';
import { useUiStore } from './stores/uiStore.js';

configureClient({
  storage: {
    getString: (key) => window.localStorage.getItem(key) ?? undefined,
    set: (key, value) => window.localStorage.setItem(key, value),
    remove: (key) => window.localStorage.removeItem(key),
    keys: (prefix) => Object.keys(window.localStorage).filter((k) => k.startsWith(prefix)),
  },
  toast: {
    error: (title, opts) => useUiStore.getState().pushError(title, opts),
    ok: (message) => useUiStore.getState().pushOk(message),
  },
  serverUrl,
  chats: {
    persistence: webChatPersistence,
    isShown: (chatId) => visibleChatIds(useLayoutStore.getState()).includes(chatId),
    artifactRepublished: refreshArtifact,
  },
});

configureDelivery({
  send: (event) => {
    const ws = getActiveWs();
    if (!ws) throw new Error('not connected to the server');
    ws.send(event);
  },
  outbox: webOutboxPlatform,
});
