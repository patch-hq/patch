import type { ChatPersistence } from '@patch/client';
import { loadCachedChatList, scheduleChatListSave } from './chatListCache';
import {
  dropTranscript,
  loadTranscript,
  pruneTranscripts,
  saveEvents,
  saveResolution,
  setBranch,
} from './transcriptCache';

/** What this phone keeps of the chats it has drawn, in MMKV. */
export const phoneChatPersistence: ChatPersistence = {
  loadList: loadCachedChatList,
  saveList: scheduleChatListSave,
  async loadTranscript(chatId) {
    const held = loadTranscript(chatId);
    return (
      held && {
        events: held.events,
        span: held.span,
        branchId: held.branchId,
        resolutions: Object.entries(held.resolutions).map(([requestId, steps]) => ({
          requestId,
          steps,
        })),
      }
    );
  },
  saveEvents: (chatId, events, span) => saveEvents(chatId, [...events], span),
  saveResolution,
  setBranch,
  dropTranscript,
  pruneTranscripts: (keep) => pruneTranscripts(new Set(keep)),
};
