import type { ChatSummary } from '../../src/chat-summary.js';

/** A roster row with the fields a query reads; the rest of a summary is not needed to list or find a chat. */
export function chatRow(chatId: string, over: Partial<ChatSummary> = {}): ChatSummary {
  return {
    chatId,
    name: null,
    preview: null,
    hostId: 'h1',
    folder: '/p/a',
    status: 'active',
    hidden: false,
    pinned: false,
    pinnedAt: null,
    snoozedUntil: null,
    lastUpdated: 1,
    lastUserActivity: 1,
    jobId: null,
    ...over,
  } as ChatSummary;
}
