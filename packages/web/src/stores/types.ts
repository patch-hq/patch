/**
 * One row of the server's folder roster (`GET /api/chats/folders`, spec/04
 * § Folders → Folder roster): a folder holding at least one non-deleted chat —
 * ARCHIVED INCLUDED — on `hostId`, stamped with its most-recent chat's
 * `lastUpdated`.
 *
 * Lives here rather than in `chatGroups.ts` because `chatGroups` already
 * imports from the store; defining it there and importing it back would be a
 * cycle.
 */
export interface FolderRosterEntry {
  folder: string;
  hostId: string;
  lastUpdated: number;
}

/**
 * The server's section counts (`GET /api/chats/counts`, spec/04 § Section
 * counts): how many chats each collapsed sidebar section holds. Each number is
 * the length of that section's own list query, so the badge on a collapsed row
 * and the rows drawn on expanding it always agree.
 */
export interface SectionCounts {
  hidden: number;
  archived: number;
  snoozed: number;
  deleted: number;
  automations: number;
}
