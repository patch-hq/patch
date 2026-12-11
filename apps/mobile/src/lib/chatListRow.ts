// A `GET /api/chats` entry as the chat store takes it (`hydrate` for the
// cold-start roster, `mergeRows` for the Archived and Hidden sections' lazy
// lists). Kept
// out of `api/rest.ts` so a test that mocks the REST client still gets the
// real mapping.

import type { ChatListEntry } from '../api/rest';
import type { ChatListRow } from '../stores/types';

export function toChatListRow(c: ChatListEntry): ChatListRow {
  return {
    chatId: c.chatId,
    name: c.name,
    hostId: c.hostId,
    folder: c.folder,
    // The server's status (spec/05 § Chat status), so a cold start draws the
    // badge the live stream does.
    ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
    permissionMode: c.permissionMode,
    status: c.status,
    pinned: c.pinned,
    pinnedAt: c.pinnedAt,
    lastUpdated: c.lastUpdated,
    // Falls back to `lastUpdated` when an older server omits the field
    // (spec/14 § Sidebar ordering) — no worse than the sort behaviour before
    // this field existed.
    lastUserActivity: c.lastUserActivity ?? c.lastUpdated,
    pendingWake: c.pendingWake,
    snoozedUntil: c.snoozedUntil,
    ...(c.snoozeRecords !== undefined ? { snoozeRecords: c.snoozeRecords } : {}),
    ...(c.snoozeShown !== undefined ? { snoozeShown: c.snoozeShown } : {}),
    ...(c.runningSince !== undefined ? { runningSince: c.runningSince } : {}),
    hidden: c.hidden,
    model: c.model,
    jobId: c.jobId,
    statusSummary: c.statusSummary,
    statusKind: c.statusKind,
    statusDeclared: c.statusDeclared,
    ...(c.statusItems !== undefined ? { statusItems: c.statusItems } : {}),
    goalSet: c.goalSet,
    reminder: c.reminder,
    reminderEvery: c.reminderEvery,
    todos: c.todos,
    disabled: c.disabled,
    ...(c.lastMessagePreview !== undefined ? { lastMessagePreview: c.lastMessagePreview } : {}),
    ...(c.lastSeq !== undefined ? { lastSeq: c.lastSeq } : {}),
    ...(c.lastMessageSeq !== undefined ? { lastMessageSeq: c.lastMessageSeq } : {}),
    ...(c.readSeq !== undefined ? { readSeq: c.readSeq } : {}),
  };
}
