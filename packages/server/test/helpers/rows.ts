import type { ChatSummary } from '../../src/chat-summary.js';

export const message = (chatId: string, seq: number, content = `message ${seq}`) =>
  ({
    type: 'chat.message',
    chatId,
    role: seq % 2 ? 'assistant' : 'user',
    content,
    seq,
    createdAt: 1000 + seq,
  }) as never;

/** A roster row with only what a test is about; the rest is what a brand new chat has. */
export const row = (chatId: string, over: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    chatId,
    name: chatId,
    folder: '/p/a',
    hostId: 'h',
    status: 'active',
    lastUpdated: 1000,
    ...over,
  }) as unknown as ChatSummary;
