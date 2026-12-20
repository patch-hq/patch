import { configureClient } from '@patch/client';
import { refreshArtifactViewer } from './stores/artifactViewerStore';
import { apiUrl } from './config';
import { phoneChatPersistence } from './lib/chatPersistence';
import { store } from './lib/credential';
import { useActiveChatStore } from './stores/activeChatStore';

configureClient({
  get storage() {
    return store();
  },
  serverUrl: apiUrl,
  chats: {
    persistence: phoneChatPersistence,
    isShown: (chatId) => useActiveChatStore.getState().activeChatId === chatId,
    artifactRepublished: (url) => refreshArtifactViewer(apiUrl(url)),
  },
});
