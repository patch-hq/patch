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
import { runQuery, type QueryDeps } from './chat-query-run.js';
import { inFlightOf, type ChatSubscriptions } from './pending-work.js';

const SCOPES: Record<NonNullable<PatchListChatsRequestEvent['scope']> | 'current', ChatQuery> = {
  current: { section: 'active' },
  archived: { section: 'archived' },
  all: { section: 'all' },
  open: { section: ['active', 'snoozed', 'hidden'] },
};

export async function listChatsPage(
  deps: QueryDeps & { subscriptions: ChatSubscriptions },
  event: PatchListChatsRequestEvent,
  sees: (row: ChatSummary) => boolean = () => true,
): Promise<Pick<PatchListChatsResponseEvent, 'chatCount' | 'next' | 'chats'>> {
  const page = await runQuery(deps, SCOPES[event.scope ?? 'current'], {
    limit: event.limit ?? LIST_CHATS_DEFAULT_LIMIT,
    ...(event.cursor === undefined ? {} : { cursor: event.cursor }),
  });
  if ('error' in page) throw new Error(page.error);
  const chats = page.chats.filter(sees);
  return {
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
      inFlight: inFlightOf(c, deps.subscriptions),
    })),
  };
}
