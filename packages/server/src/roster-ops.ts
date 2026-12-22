// The roster's database work: single rows by id, and the chat query. Every read is a page of rows from an index
// in the order asked for, or a count that stops at a cap.

import {
  goalSetFromLegacy,
  type ChatQuery,
  type ChatQueryFilters,
  type ChatSort,
} from '@patch/wire';
import { defineOps, defineStatements, statementSql as sqlOf, type Params } from './db/registry.js';
import type { Tx } from './db/tx.js';
import {
  compareKeys,
  keysOf,
  leadsFor,
  listStatement,
  partsOf,
  COUNT_IDS_STATEMENT,
  COUNT_STATEMENT,
  type Lead,
  type Part,
  type Phase,
  type SortBy,
  type Value,
} from './roster-query.js';
import { BEYOND, type Key } from './roster-keys.js';

/** A section is counted up to this many chats; past it the answer is "this many or more". */
export const COUNT_CAP = 10_000;

const S = defineStatements('roster', {
  get: 'SELECT row_json FROM chats WHERE chat_id = :chatId',
  put: `INSERT INTO chats (chat_id, row_json) VALUES (:chatId, :json)
    ON CONFLICT (chat_id) DO UPDATE SET row_json = excluded.row_json`,
  remove: 'DELETE FROM chats WHERE chat_id = :chatId',
  nextFeed: 'SELECT coalesce(max(feed_pos), 0) + 1 AS n FROM chats WHERE feed_pos IS NOT NULL',
  feedHead: 'SELECT coalesce(max(feed_pos), 0) AS n FROM chats WHERE feed_pos IS NOT NULL',
  changed: `SELECT row_json FROM chats WHERE feed_pos IS NOT NULL AND feed_pos > :after
    ORDER BY feed_pos LIMIT :n`,
  bySpawnLocalId: 'SELECT row_json FROM chats WHERE spawn_local_id = :localId',
  busyOnHost: `SELECT row_json FROM chats
    WHERE host_id = :hostId AND chat_state IS NOT 'idle' AND chat_id > :after
    ORDER BY chat_id LIMIT :n`,
  recentOnHost: `SELECT row_json, last_updated FROM chats
    WHERE host_id = :hostId AND last_updated >= :since AND last_updated <= :at
      AND NOT (last_updated = :at AND chat_id <= :after)
    ORDER BY last_updated DESC, chat_id LIMIT :n`,
  nextFolder: 'SELECT folder FROM chats WHERE folder > :after ORDER BY folder LIMIT 1',
  newestIn: `SELECT host_id, last_updated FROM chats
    WHERE folder = :folder AND state = :state ORDER BY last_updated DESC LIMIT 1`,
});

type Row = Record<string, unknown> & { chatId: string };

function stored(row: Row): string {
  return JSON.stringify(row);
}

function readRow(json: unknown): Row {
  const { projectKey: _derived, ...row } = JSON.parse(json as string) as Row & {
    projectKey?: string;
  };
  void _derived;
  return withReadableGoalSet(row as Row);
}

/**
 * A row stored before goals took their current shape (protocol 18) can hold a goal set the wire no
 * longer reads: a 'met' phase, a goal with no title. One such row would make a whole chat list
 * undecodable, so an old set is read into today's shape. One that is neither shape is dropped,
 * loudly; the chat's host sends its goal set, migrated from the chat's own meta, with its next state.
 */
export function withReadableGoalSet(row: Row): Row {
  if (row['goalSet'] === undefined || row['goalSet'] === null) return row;
  const set = goalSetFromLegacy(row['goalSet']);
  if (set !== null) return set === row['goalSet'] ? row : { ...row, goalSet: set };
  console.error(
    `roster: chat ${row.chatId} has a stored goal set in no shape this server reads; dropped until its host sends the current one`,
  );
  return { ...row, goalSet: null };
}

export interface Cursor {
  phase: Phase;
  key: Value[];
}

export interface ListAsk {
  query: Pick<ChatQuery, 'section' | 'filters' | 'sort'>;
  /** Only these chats: what the search found. */
  chatIds: string[] | null;
  limit: number;
  cursor: Cursor | null;
  now: number;
}

export interface ListPage {
  rows: Row[];
  next: Cursor | null;
}

const range = (r: { from?: number; to?: number } | undefined) => ({
  Has: r ? 1 : 0,
  From: r?.from ?? null,
  To: r?.to ?? null,
});

function filterParams(f: ChatQueryFilters = {}): Params {
  const prefixed = (name: string, r: { from?: number; to?: number } | undefined) =>
    Object.fromEntries(Object.entries(range(r)).map(([k, v]) => [`${name}${k}`, v]));
  return {
    folders: f.folders ? JSON.stringify(f.folders) : null,
    hosts: f.hostIds ? JSON.stringify(f.hostIds) : null,
    filterPinned: f.pinned === undefined ? null : f.pinned ? 1 : 0,
    statuses: f.statuses ? JSON.stringify(f.statuses) : null,
    autoAny: f.automation === 'any' ? 1 : 0,
    autoNone: f.automation === 'none' ? 1 : 0,
    jobs: typeof f.automation === 'object' ? JSON.stringify(f.automation.jobIds) : null,
    ...prefixed('messages', f.messages && { from: f.messages.min, to: f.messages.max }),
    ...prefixed('archived', f.archivedAt),
    ...prefixed('deletedAt', f.deletedAt),
    ...prefixed('activity', f.lastUserActivity),
    ...prefixed('created', f.createdAt),
  };
}

function partParams(part: Part, now: number): Params {
  return {
    state: part.state,
    snooze: part.snooze,
    onlyPinned: part.pinned,
    onlyJob: part.job,
    now,
  };
}

/** Only the parameters a statement names, since SQLite refuses the rest; one it names and lacks is a bug. */
function bind(sql: string, all: Params): Params {
  const out: Params = {};
  for (const [, name] of sql.matchAll(/:([A-Za-z][A-Za-z0-9]*)/g)) {
    if (!(name! in all)) throw new Error(`no value for :${name}`);
    out[name!] = all[name!]!;
  }
  return out;
}

function sortOf(sort: ChatSort | undefined): {
  by: SortBy;
  dir: 'asc' | 'desc';
  pinnedFirst: boolean;
} {
  const s = sort ?? { by: 'updated' as const, pinnedFirst: true };
  if (s.by === 'relevance')
    throw new Error("sorting by relevance is the search's, not the roster's");
  return { by: s.by, dir: s.dir ?? 'desc', pinnedFirst: s.pinnedFirst === true };
}

/** With no cursor the first key is bounded by what lies beyond every value, so the seek never excludes a row. */
function cursorParams(keys: Key[], cursor: Cursor | null): Params {
  const params: Params = { hasCursor: cursor ? 1 : 0 };
  keys.forEach((k, i) => {
    params[`k${i}`] = cursor?.key[i] ?? (i === 0 ? BEYOND[k.kind][k.dir] : null);
  });
  return params;
}

function leadsOf(
  ask: ListAsk,
  by: SortBy,
  dir: 'asc' | 'desc',
  phase: Phase,
): Array<[Lead, Params]> {
  const f = ask.query.filters;
  if (ask.chatIds) return [['ids', { ids: JSON.stringify(ask.chatIds) }]];
  if (!leadsFor(by, dir, phase)) return [['state', {}]];
  if (f?.folders) return f.folders.map((folder): [Lead, Params] => ['folder', { folder }]);
  if (typeof f?.automation === 'object') {
    return f.automation.jobIds.map((job): [Lead, Params] => ['job', { job }]);
  }
  return [['state', {}]];
}

type Keyed = { row: Row; key: Value[] };

/** The chats of a phase in order, after the cursor: each part and lead is a sorted page, merged. */
function phaseRows(
  tx: Tx,
  ask: ListAsk,
  phase: Phase,
  cursor: Cursor | null,
  need: number,
): Keyed[] {
  const { by, dir } = sortOf(ask.query.sort);
  const keys = keysOf(phase, by, dir);
  const found: Keyed[] = [];
  for (const part of partsOf(ask.query)) {
    if (phase === 'rest' && part.pinned === 1) continue;
    for (const [lead, leadParams] of leadsOf(ask, by, dir, phase)) {
      const sql = listStatement(phase, lead, by, dir);
      const params = {
        ...filterParams(ask.query.filters),
        ...partParams(part, ask.now),
        ...cursorParams(keys, cursor),
        ...leadParams,
        n: need,
      };
      for (const r of tx.all(sql, bind(sqlOf(sql), params))) {
        found.push({ row: readRow(r.row_json), key: keys.map((_, i) => r[`k${i}`] as Value) });
      }
    }
  }
  found.sort((a, b) => compareKeys(keys, a.key, b.key));
  return found
    .filter((k, i) => i === 0 || k.row.chatId !== found[i - 1]!.row.chatId)
    .slice(0, need);
}

/** Writes the row at the next position of the account feed and returns it as stored. A subagent's row has none: no device that catches up from the feed hears of it. */
function put(tx: Tx, row: Row): Row {
  const { feedPos: _was, ...unplaced } = row;
  void _was;
  const json = stored(
    row.subagentOf === undefined
      ? { ...unplaced, feedPos: tx.get(S.nextFeed, {})!.n as number }
      : unplaced,
  );
  tx.run(S.put, { chatId: row.chatId, json });
  return readRow(json);
}

export interface HostPage {
  rows: Row[];
  /** Where the next page starts; null on the last. */
  next: { at: number; after: string } | null;
}

export const ROSTER = defineOps('roster', {
  upsert: (tx, p: { row: Row }): Row => put(tx, p.row),

  /** Shallow-merges `partial` into the row and returns it; null when there is no such chat. */
  patch: (tx, p: { chatId: string; partial: Partial<Row> }): Row | null => {
    const held = tx.get(S.get, { chatId: p.chatId });
    if (held === undefined) return null;
    return put(tx, { ...readRow(held.row_json), ...p.partial } as Row);
  },

  remove: (tx, p: { chatId: string }) => {
    tx.run(S.remove, p);
  },

  get: (tx, p: { chatId: string }): Row | null => {
    const held = tx.get(S.get, p);
    return held === undefined ? null : readRow(held.row_json);
  },

  /** Where the account feed has got to: the position the newest change was written at. */
  feedHead: (tx): number => tx.get(S.feedHead, {})!.n as number,

  /** The rows that changed after a feed position, oldest change first. */
  changedSince: (tx, p: { after: number; limit: number }): Row[] =>
    tx.all(S.changed, { after: p.after, n: p.limit }).map((r) => readRow(r.row_json)),

  bySpawnLocalId: (tx, p: { localId: string }): Row | null => {
    const found = tx.get(S.bySpawnLocalId, p);
    return found === undefined ? null : readRow(found.row_json);
  },

  /** A page of a host's chats that are doing something (any status but idle), by chat id. */
  busyOnHost: (tx, p: { hostId: string; after: string; limit: number }): Row[] =>
    tx
      .all(S.busyOnHost, { hostId: p.hostId, after: p.after, n: p.limit })
      .map((r) => readRow(r.row_json)),

  /** A page of a host's chats updated at or after `since`, newest first. */
  recentOnHost: (
    tx,
    p: { hostId: string; since: number; at: number; after: string; limit: number },
  ): HostPage => {
    const found = tx.all(S.recentOnHost, {
      hostId: p.hostId,
      since: p.since,
      at: p.at,
      after: p.after,
      n: p.limit + 1,
    });
    const page = found.slice(0, p.limit);
    const last = page.at(-1);
    return {
      rows: page.map((r) => readRow(r.row_json)),
      next:
        found.length > p.limit && last
          ? { at: last.last_updated as number, after: readRow(last.row_json).chatId }
          : null,
    };
  },

  list: (tx, ask: ListAsk): ListPage => {
    const { pinnedFirst } = sortOf(ask.query.sort);
    const phases: Phase[] = pinnedFirst ? ['pinned', 'rest'] : ['any'];
    const rows: Keyed[] = [];
    const phaseOf: Phase[] = [];
    for (const phase of phases.slice(ask.cursor ? phases.indexOf(ask.cursor.phase) : 0)) {
      const here = phase === ask.cursor?.phase ? ask.cursor : null;
      for (const r of phaseRows(tx, ask, phase, here, ask.limit + 1 - rows.length)) {
        rows.push(r);
        phaseOf.push(phase);
      }
      if (rows.length > ask.limit) break;
    }
    const page = rows.slice(0, ask.limit);
    const last = page.at(-1);
    return {
      rows: page.map((r) => r.row),
      next:
        rows.length > ask.limit && last
          ? { phase: phaseOf[page.length - 1]!, key: last.key }
          : null,
    };
  },

  /** The chats the query matches, counted up to the cap. */
  count: (
    tx,
    ask: Pick<ListAsk, 'query' | 'chatIds' | 'now'>,
  ): { count: number; capped: boolean } => {
    const ids = new Set<unknown>();
    const statement = ask.chatIds ? COUNT_IDS_STATEMENT : COUNT_STATEMENT;
    for (const part of partsOf(ask.query)) {
      const params = {
        ...filterParams(ask.query.filters),
        ...partParams(part, ask.now),
        ids: ask.chatIds ? JSON.stringify(ask.chatIds) : null,
        n: COUNT_CAP + 1,
      };
      for (const r of tx.all(statement, bind(sqlOf(statement), params))) ids.add(r.chat_id);
    }
    return { count: Math.min(ids.size, COUNT_CAP), capped: ids.size > COUNT_CAP };
  },

  /**
   * One row per folder that holds a chat that is not deleted or a special thread, with its newest chat's time
   * and host, newest first. It steps from folder to folder through an index, so it costs the folders there
   * are, however many chats they hold.
   */
  folders: (tx): Array<{ folder: string; hostId: string; lastUpdated: number }> => {
    const found: Array<{ folder: string; hostId: string; lastUpdated: number }> = [];
    for (let after = ''; ; ) {
      const next = tx.get(S.nextFolder, { after });
      if (next === undefined) break;
      const folder = next.folder as string;
      after = folder;
      const newest = (['normal', 'hidden', 'archived'] as const)
        .map((state) => tx.get(S.newestIn, { folder, state }))
        .filter((r) => r !== undefined)
        .sort((a, b) => (b.last_updated as number) - (a.last_updated as number))[0];
      if (newest) {
        found.push({
          folder,
          hostId: newest.host_id as string,
          lastUpdated: newest.last_updated as number,
        });
      }
    }
    return found.sort((a, b) => b.lastUpdated - a.lastUpdated || a.folder.localeCompare(b.folder));
  },
});
