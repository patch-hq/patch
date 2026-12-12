// A chat row as the server serves it, made into the row the surface draws.
// One mapping for every list: the cold-start roster, a lifecycle view's pages
// and the snoozed chats the sidebar folds into their project.
import { whenReached } from '@patch/wire';
import type { ChatSummaryRow } from '../api/rest.js';
import { api } from '../api/rest.js';
import type { RowInput } from '../stores/chat/rows.js';
import { mergeSnapshotRow } from '../stores/chat/rows.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

export function rowFromServer(c: ChatSummaryRow): RowInput {
  return {
    chatId: c.chatId,
    name: c.name,
    hostId: c.hostId,
    permissionMode: c.permissionMode,
    preview: c.preview,
    goalSet: c.goalSet,
    reminder: c.reminder,
    pendingWake: c.pendingWake,
    folder: c.folder,
    status: c.status,
    pinned: c.pinned,
    pinnedAt: c.pinnedAt,
    disabled: c.disabled === true,
    lastUpdated: c.lastUpdated,
    lastUserActivity: c.lastUserActivity,
    lastActivityAt: c.lastActivityAt,
    readSeq: c.readSeq,
    lastMessageSeq: c.lastMessageSeq,
    ...(c.createdAt !== undefined ? { createdAt: c.createdAt } : {}),
    jobId: c.jobId,
    backgroundTasks: c.backgroundTasks,
    runningAgents: c.runningAgents,
    ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
    hidden: c.hidden,
    snoozedUntil: c.snoozedUntil,
    ...(c.snoozeRecords ? { snoozeRecords: c.snoozeRecords } : {}),
    ...(c.snoozeShown !== undefined ? { snoozeShown: c.snoozeShown } : {}),
    ...(c.runningSince !== undefined ? { runningSince: c.runningSince } : {}),
  };
}

/** The full row a list draws from a server row, standing apart from the chat store. */
export function drawnRow(c: ChatSummaryRow): ChatRow {
  return mergeSnapshotRow(undefined, rowFromServer(c));
}

/** Fold every snoozed chat into the store, a page at a time: the sidebar draws a snoozed project's chats inside the project. */
export async function loadSnoozedChats(): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await whenReached(() =>
      api.queryChats({
        query: { section: 'snoozed' },
        limit: 200,
        ...(cursor !== undefined ? { cursor } : {}),
      }),
    );
    useChatStore.getState().mergeChats(page.chats.map(rowFromServer));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
}
