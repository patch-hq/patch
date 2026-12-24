// Search across every chat on the account for the agent tool
// (spec/06 § Cross-chat toolset — `patch_search_chats`): the same search and ranking as the REST one,
// shaped for an agent.
import type { ChatSummary, PatchSearchChatsResponseEvent } from '@patch/wire';
import { runQuery, type QueryDeps } from './chat-query-run.js';

export const SEARCH_DEFAULT_LIMIT = 20;

type Answer = Omit<PatchSearchChatsResponseEvent, 'type' | 'sourceChatId' | 'query'>;

export async function searchChats(
  deps: QueryDeps,
  query: string,
  limit: number = SEARCH_DEFAULT_LIMIT,
  sees: (row: ChatSummary) => boolean = () => true,
): Promise<Answer> {
  const page = await runQuery(deps, { section: 'all', text: query }, { limit });
  if ('error' in page) throw new Error(page.error);
  return {
    results: page.chats.filter(sees).map((chat) => {
      const hit = page.hits.get(chat.chatId)!;
      return {
        chatId: chat.chatId,
        hostId: chat.hostId,
        name: chat.name,
        folder: chat.folder,
        status: chat.status,
        hidden: chat.hidden && chat.status === 'active',
        snoozed: deps.store.roster.isSnoozed(chat),
        lastUpdated: chat.lastUpdated,
        matchedIn: [
          ...(hit.nameMatch ? (['name'] as const) : []),
          ...(hit.messageMatches > 0 ? (['messages'] as const) : []),
        ],
        excerpts:
          hit.snippet === null
            ? []
            : [
                {
                  seq: hit.snippet.seq,
                  role: hit.snippet.role,
                  text: hit.snippet.text,
                  ts: hit.snippet.createdAt,
                },
              ],
      };
    }),
    truncated: page.nextCursor !== null,
    chatsWithoutLog: 0,
  };
}
