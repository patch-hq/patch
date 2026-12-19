import type { ChatSummaryRow } from '../api/rest.js';
import type { RowInput } from '../stores/chat/rows.js';

/** A chat fetched by id, as the roster holds it. A hidden chat stays out of the active list (spec/04 § Hidden). */
export function rowFromSummary(c: ChatSummaryRow): RowInput {
  return {
    chatId: c.chatId,
    name: c.name,
    preview: c.preview,
    goalSet: c.goalSet,
    reminder: c.reminder,
    pendingWake: c.pendingWake,
    todos: c.todos,
    hostId: c.hostId,
    permissionMode: c.permissionMode,
    folder: c.folder,
    ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
    status: c.status,
    pinned: c.pinned,
    pinnedAt: c.pinnedAt,
    disabled: c.disabled,
    lastUpdated: c.lastUpdated,
    lastUserActivity: c.lastUserActivity,
    readSeq: c.readSeq,
    lastMessageSeq: c.lastMessageSeq,
    jobId: c.jobId,
    hidden: c.hidden,
  };
}
