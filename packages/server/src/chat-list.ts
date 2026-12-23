// `patch.list_chats` as the server answers it (spec/03 § Cross-chat tools): one page of the chats the scope
// names, newest first. A request that gives a `limit` pages with `cursor` and `next`; one that does not gets
// the first LIST_CHATS_DEFAULT_LIMIT chats and no `next`.
import {
  LIST_CHATS_DEFAULT_LIMIT,
  type ChatQuery,
  type ChatSummary,
  type PatchListChatsRequestEvent,
  type PatchListChatsResponseEvent,
} from '@patch/wire';
import { pendingWork } from './pending-work.js';
import { runQuery, type QueryDeps } from './chat-query-run.js';

const SCOPES: Record<NonNullable<PatchListChatsRequestEvent['scope']> | 'current', ChatQuery> = {
  current: { section: 'active' },
  archived: { section: 'archived' },
  all: { section: 'all' },
  open: { section: ['active', 'snoozed', 'hidden'] },
};

export async function answerListChats(
  deps: QueryDeps,
  event: PatchListChatsRequestEvent,
  sees: (row: ChatSummary) => boolean = () => true,
): Promise<PatchListChatsResponseEvent> {
  const page = await runQuery(deps, SCOPES[event.scope ?? 'current'], {
    limit: event.limit ?? LIST_CHATS_DEFAULT_LIMIT,
    ...(event.cursor === undefined ? {} : { cursor: event.cursor }),
  });
  if ('error' in page) throw new Error(page.error);
  const chats = page.chats.filter(sees);
  return {
    type: 'patch.list_chats.response',
    sourceChatId: event.sourceChatId,
    chatCount: chats.length,
    ...(event.limit !== undefined && page.nextCursor !== null ? { next: page.nextCursor } : {}),
    chats: chats.map((c) => ({
      chatId: c.chatId,
      hostId: c.hostId,
      name: c.name,
      preview: c.preview,
      folder: c.folder,
      status: c.status,
      hidden: c.hidden,
      snoozed: deps.store.roster.isSnoozed(c),
      job: c.jobId !== null,
      ...(c.chatStatus !== undefined ? { chatStatus: c.chatStatus } : {}),
      pinned: c.pinned,
      pinnedAt: c.pinnedAt,
      lastUpdated: c.lastUpdated,
      statusSummary: c.statusSummary,
      inFlight: pendingWork(c),
    })),
  };
}
