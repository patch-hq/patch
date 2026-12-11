// Search across every chat on the account for the agent tool
// (spec/06 § Cross-chat toolset — `patch_search_chats`): the same index and
// ranking as the REST search, shaped for an agent.
import type { PatchSearchChatsResponseEvent } from '@patch/wire';
import { search, type SearchDeps } from './chat-search-hits.js';

export const SEARCH_DEFAULT_LIMIT = 20;

type Answer = Omit<PatchSearchChatsResponseEvent, 'type' | 'sourceChatId' | 'query'>;

export function searchChats(
  deps: SearchDeps,
  query: string,
  limit: number = SEARCH_DEFAULT_LIMIT,
): Answer {
  const found = search(deps, query);
  const index = deps.chatLogStore.search;
  const indexed = index.indexedChats();
  const results = found.withSnippets(found.hits.slice(0, limit)).map((hit) => ({
    chatId: hit.chatId,
    hostId: hit.hostId,
    name: hit.name,
    folder: hit.folder,
    status: hit.status,
    hidden: hit.section === 'hidden',
    snoozed: hit.section === 'snoozed',
    lastUpdated: hit.lastUpdated,
    matchedIn: [
      ...(hit.nameMatch ? (['name'] as const) : []),
      ...(hit.messageMatches > 0 ? (['messages'] as const) : []),
    ],
    excerpts:
      hit.snippet === null
        ? []
        : [
            {
              seq: hit.snippet.seq ?? -1,
              role: hit.snippet.role,
              text: hit.snippet.text,
              ts: hit.snippet.createdAt,
            },
          ],
  }));
  return {
    results: results,
    truncated: found.hits.length > limit,
    chatsWithoutLog: deps.chatRegistry
      .list({ section: 'all' })
      .filter((c) => !indexed.has(c.chatId)).length,
    ...(index.indexing === null ? {} : { indexing: index.indexing }),
  };
}
