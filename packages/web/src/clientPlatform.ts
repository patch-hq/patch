import {
  configureClient,
  configureDelivery,
  configureDrafts,
  NOT_CONNECTED_MESSAGE,
  usePreferencesStore,
  type KeyValueStorage,
} from '@patch/client';
import { installDeviceChecker } from './check/install.js';
import { setAutoUpdateHosts } from './lib/autoUpdatePref.js';
import { webOutboxPlatform } from './lib/outbox.js';
import { webDraftsPlatform } from './stores/composerAttachmentStore.js';
import { getActiveWs } from './api/ws.js';
import { refreshArtifact } from './lib/artifactRefresh.js';
import { webCredentialPlatform, webRestPlatform } from './lib/restPlatform.js';
import { webChatPersistence } from './lib/chatPersistence.js';
import { watchInternet } from './lib/network.js';
import { serverUrl } from './lib/serverOrigin.js';
import { visibleChatIds } from './model/select.js';
import { useLayoutStore } from './stores/layoutStore.js';
import { useUiStore } from './stores/uiStore.js';

const storage: KeyValueStorage = {
  getString: (key) => window.localStorage.getItem(key) ?? undefined,
  set: (key, value) => window.localStorage.setItem(key, value),
  remove: (key) => window.localStorage.removeItem(key),
  keys: (prefix) => Object.keys(window.localStorage).filter((k) => k.startsWith(prefix)),
};

configureClient({
  storage,
  toast: {
    error: (title, opts) => useUiStore.getState().pushError(title, opts),
    ok: (message) => useUiStore.getState().pushOk(message),
  },
  serverUrl,
  credential: webCredentialPlatform,
  rest: webRestPlatform,
  chats: {
    persistence: webChatPersistence,
    isShown: (chatId) => visibleChatIds(useLayoutStore.getState()).includes(chatId),
    artifactRepublished: refreshArtifact,
  },
});

configureDelivery({
  send: (event) => {
    const ws = getActiveWs();
    if (!ws) throw new Error(NOT_CONNECTED_MESSAGE);
    ws.send(event);
  },
  outbox: webOutboxPlatform,
});

configureDrafts(webDraftsPlatform);

usePreferencesStore.subscribe((s) => {
  if (s.preferences) setAutoUpdateHosts(s.preferences.autoUpdateHosts);
});

watchInternet();

installDeviceChecker();
