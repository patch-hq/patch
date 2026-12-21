// A chat row as the server serves it, made into the row a surface draws. One mapping for every list:
// the cold-start roster, a lifecycle view's pages and the snoozed chats a sidebar folds into their project.

import type { ChatSummaryRow } from '@patch/wire';
import type { ChatRow } from '../chat/row.js';
import { mergeSnapshotRow, type RowInput } from '../chat/rows.js';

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
    model: c.model,
    statusSummary: c.statusSummary,
    statusKind: c.statusKind,
    statusDeclared: c.statusDeclared,
    ...(c.statusItems !== undefined ? { statusItems: c.statusItems } : {}),
    todos: c.todos,
    ...(c.lastMessagePreview !== undefined ? { lastMessagePreview: c.lastMessagePreview } : {}),
    ...(c.lastSeq !== undefined ? { lastSeq: c.lastSeq } : {}),
  };
}

/** The full row a list draws from a server row, standing apart from the chat store. */
export function drawnRow(c: ChatSummaryRow): ChatRow {
  return mergeSnapshotRow(undefined, rowFromServer(c));
}
