import type { ChatPersistence } from '@patch/client';
import { loadChatList, scheduleChatListSave } from './chatListCache.js';
import {
  dropTranscript,
  loadTranscript,
  pruneTranscripts,
  saveEvents,
  saveResolution,
  setBranch,
  trimCache,
} from './transcriptCache.js';

/** What this browser keeps of the chats it has drawn, in IndexedDB. */
export const webChatPersistence: ChatPersistence = {
  loadList: loadChatList,
  saveList: scheduleChatListSave,
  loadTranscript(chatId) {
    void trimCache();
    return loadTranscript(chatId);
  },
  saveEvents: (chatId, events, span) => void saveEvents(chatId, [...events], span),
  saveResolution: (chatId, requestId, decision, answers) =>
    void saveResolution(chatId, requestId, decision, answers),
  setBranch: (chatId, branchId) => void setBranch(chatId, branchId),
  dropTranscript: (chatId) => void dropTranscript(chatId),
  pruneTranscripts: (keep) => void pruneTranscripts(new Set(keep)),
};
