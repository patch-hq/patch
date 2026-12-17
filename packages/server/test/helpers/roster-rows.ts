import type { ChatRegistry } from '../../src/chat-registry.js';
import type { Roster } from '../../src/roster.js';

const SECTIONS = ['all', 'deleted'] as const;

/** Writes every chat the registry holds to the roster, until the registry's own writes reach it. */
export async function mirrorToRoster(registry: ChatRegistry, roster: Roster): Promise<void> {
  for (const section of SECTIONS) {
    for (const row of registry.list({ section })) await roster.upsert(row);
  }
}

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
