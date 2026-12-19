// What each sort orders by, as SQL on the `chats` columns. The sort statements and the indexes that serve them
// are both written from this, so an index is always exactly the order its statement asks for.
//
// A chat with no value comes last whichever way a key runs, so a missing value reads as the lowest (descending)
// or the highest (ascending) there is. Keys are then never null, and an index can seek to a cursor.

import type { ChatSortKey } from '@patch/wire';

export type SortBy = Exclude<ChatSortKey, 'relevance'>;
export type Dir = 'asc' | 'desc';
export type Value = number | string;

/** `SNOOZE_UNTIL_COMPLETE` in the wire package, repeated so a worker thread need not load the wire schemas; a test holds them equal. */
export const SNOOZE_COMPLETE = 8_640_000_000_000_000;

export interface Key {
  sql: string;
  dir: Dir;
  kind: 'number' | 'text';
}

/** The value a key reads as when it is missing, and the bound that lies beyond every real value in `dir`. */
const MISSING = {
  number: { desc: '-1', asc: '9007199254740991' },
  text: { desc: "''", asc: 'char(1114111)' },
} as const;
export const BEYOND: Record<Key['kind'], Record<Dir, Value>> = {
  number: { desc: Number.MAX_SAFE_INTEGER, asc: -1 },
  text: { desc: String.fromCodePoint(1114111), asc: '' },
};

function key(column: string, dir: Dir, kind: Key['kind'], missing = false): Key {
  return { sql: missing ? `coalesce(${column}, ${MISSING[kind][dir]})` : column, dir, kind };
}

const ACTIVITY = key('last_user_activity', 'desc', 'number');

export function primary(by: SortBy, dir: Dir): Key[] {
  switch (by) {
    case 'archivedAt':
      return [key('archived_at', dir, 'number', true), ACTIVITY];
    case 'deletedAt':
      return [key('deleted_at', dir, 'number', true), ACTIVITY];
    case 'snoozedUntil':
      return [
        key(
          `(CASE WHEN snoozed_until = ${SNOOZE_COMPLETE} THEN NULL ELSE snoozed_until END)`,
          dir,
          'number',
          true,
        ),
      ];
    case 'lastActivity':
      return [key('last_user_activity', dir, 'number')];
    case 'created':
      return [key('created_at', dir, 'number', true), ACTIVITY];
    case 'name':
      return [key('name_key', dir, 'text', true)];
    case 'messages':
      return [key('message_count', dir, 'number', true)];
    case 'project':
      return [key('project_key', dir, 'text'), key('last_updated', 'desc', 'number')];
    case 'updated':
      return [key('last_updated', dir, 'number')];
  }
}

export const SORTS: readonly SortBy[] = [
  'archivedAt',
  'deletedAt',
  'snoozedUntil',
  'lastActivity',
  'created',
  'name',
  'messages',
  'project',
  'updated',
];

/** Snoozed is a small section, so its sort reads the section and orders it. Every other sort has an index. */
export const INDEXED_SORTS = SORTS.filter((by) => by !== 'snoozedUntil');

/** The sorts a folder or a job leads, newest first: the ones the sidebar's project and automation views use. */
export const LEAD_SORTS: ReadonlySet<SortBy> = new Set(['updated', 'lastActivity']);
