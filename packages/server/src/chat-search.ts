// Search across every chat on the account (spec/06 § Cross-chat toolset —
// `patch_search_chats`). Answered from what the server already holds: the chat
// index (name, folder, summary) and the transcripts that have passed through it.
// A chat the server holds no transcript for is searched by metadata only, and
// the answer says how many those were, so a miss is never read as "not there".

import type { ChatQuery } from '@patch/wire';
import type { ChatRegistry, ChatSummary } from './chat-registry.js';
import type { ChatLogStore } from './chat-log-store.js';
import { rankOf, rankRows } from './chat-query.js';
import { matchChatText, parseText, relevanceOf, type TextMatch } from './chat-text-match.js';

export const SEARCH_DEFAULT_LIMIT = 20;

export type SearchField = 'name' | 'folder' | 'summary' | 'messages';

export interface ChatSearchResult {
  chatId: string;
  hostId: string;
  name: string | null;
  folder: string;
  status: 'active' | 'archived' | 'errored' | 'deleted';
  hidden: boolean;
  snoozed: boolean;
  lastUpdated: number;
  matchedIn: SearchField[];
  excerpts: Array<{ seq: number; role: string; text: string; ts: number | null }>;
}

export interface ChatSearchAnswer {
  results: ChatSearchResult[];
  truncated: boolean;
  chatsWithoutLog: number;
}

/**
 * Reading a transcript is synchronous, so a search across a large account would
 * hold the server's event loop for seconds, and every live call relayed through
 * it would hear nothing for that long. The search yields between chats.
 */
export async function searchChats(
  deps: { chatRegistry: ChatRegistry; chatLogStore: ChatLogStore },
  query: string,
  limit: number = SEARCH_DEFAULT_LIMIT,
): Promise<ChatSearchAnswer> {
  const text = parseText(query);
  const asked: ChatQuery = { section: 'all', text: query };
  const found = new Map<string, { m: TextMatch; score: number }>();
  const matched: ChatSummary[] = [];
  let chatsWithoutLog = 0;
  for (const chat of deps.chatRegistry.list(asked)) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (!deps.chatLogStore.hasRecord(chat.chatId)) chatsWithoutLog += 1;
    const m = matchChatText(chat, text, deps.chatLogStore);
    if (!m.name && !m.folder && !m.summary && m.record === null) continue;
    found.set(chat.chatId, { m, score: relevanceOf(chat, m, text) });
    matched.push(chat);
  }
  const ranked = rankRows(
    matched,
    rankOf(asked, (id) => found.get(id)?.score ?? 0),
  );
  const results = ranked.slice(0, limit).map(({ row: chat }): ChatSearchResult => {
    const { m } = found.get(chat.chatId)!;
    const matchedIn: SearchField[] = [];
    if (m.name) matchedIn.push('name');
    if (m.folder) matchedIn.push('folder');
    if (m.summary) matchedIn.push('summary');
    if (m.record !== null) matchedIn.push('messages');
    return {
      chatId: chat.chatId,
      hostId: chat.hostId,
      name: chat.name,
      folder: chat.folder,
      status: chat.status,
      hidden: chat.hidden,
      snoozed: deps.chatRegistry.isSnoozed(chat),
      lastUpdated: chat.lastUpdated,
      matchedIn,
      excerpts:
        m.record === null
          ? []
          : [
              {
                seq: m.record.snippet.seq ?? -1,
                role: m.record.snippet.role,
                text: m.record.snippet.text,
                ts: m.record.snippet.createdAt,
              },
            ],
    };
  });
  return { results, truncated: ranked.length > limit, chatsWithoutLog };
}
