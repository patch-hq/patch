import { configureClient } from '@patch/client';
import { refreshArtifact } from './lib/artifactRefresh.js';
import { webChatPersistence } from './lib/chatPersistence.js';
import { serverUrl } from './lib/serverOrigin.js';
import { visibleChatIds } from './model/select.js';
import { useLayoutStore } from './stores/layoutStore.js';

configureClient({
  storage: {
    getString: (key) => window.localStorage.getItem(key) ?? undefined,
    set: (key, value) => window.localStorage.setItem(key, value),
    remove: (key) => window.localStorage.removeItem(key),
  },
  serverUrl,
  chats: {
    persistence: webChatPersistence,
    isShown: (chatId) => visibleChatIds(useLayoutStore.getState()).includes(chatId),
    artifactRepublished: refreshArtifact,
  },
});
