// The roster's database work: single rows by id, and the chat query. Every read is a page of rows from an index
// in the order asked for, or a count that stops at a cap.

import type { ChatQuery, ChatQueryFilters, ChatSort } from '@patch/wire';
import { defineOps, defineStatements, statementSql as sqlOf, type Params } from './db/registry.js';
import type { Tx } from './db/tx.js';
import {
  compareKeys,
  keysOf,
  leadsFor,
  listStatement,
  partsOf,
  COUNT_STATEMENT,
  type Lead,
  type Part,
  type Phase,
  type SortBy,
  type Value,
} from './roster-query.js';

/** A section is counted up to this many chats; past it the answer is "this many or more". */
export const COUNT_CAP = 10_000;

const S = defineStatements('roster', {
  get: 'SELECT row_json FROM chats WHERE chat_id = :chatId',
  put: `INSERT INTO chats (chat_id, row_json) VALUES (:chatId, :json)
    ON CONFLICT (chat_id) DO UPDATE SET row_json = excluded.row_json`,
  remove: 'DELETE FROM chats WHERE chat_id = :chatId',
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
  return row as Row;
}

export interface Cursor {
  phase: Phase;
  key: Value[];
}

export interface ListAsk {
  query: Pick<ChatQuery, 'section' | 'filters' | 'sort'>;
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

/** The sentinel a first key is bounded by when there is no cursor, so the seek bound never excludes a row. */
const UNBOUNDED = { desc: Number.MAX_SAFE_INTEGER, asc: Number.MIN_SAFE_INTEGER };

function cursorParams(phase: Phase, dir: 'asc' | 'desc', cursor: Cursor | null): Params {
  const params: Params = { hasCursor: cursor ? 1 : 0 };
  const width = 8;
  for (let i = 0; i < width; i++) params[`k${i}`] = cursor?.key[i] ?? null;
  if (!cursor) params.k0 = phase === 'pinned' ? null : UNBOUNDED[dir];
  return params;
}

function leadsOf(
  ask: ListAsk,
  by: SortBy,
  dir: 'asc' | 'desc',
  phase: Phase,
): Array<[Lead, Params]> {
  const f = ask.query.filters;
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
        ...cursorParams(phase, dir, cursor),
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

export const ROSTER = defineOps('roster', {
  upsert: (tx, p: { row: Row }) => {
    tx.run(S.put, { chatId: p.row.chatId, json: stored(p.row) });
  },

  /** Shallow-merges `partial` into the row and returns it; null when there is no such chat. */
  patch: (tx, p: { chatId: string; partial: Partial<Row> }): Row | null => {
    const held = tx.get(S.get, { chatId: p.chatId });
    if (held === undefined) return null;
    const row = { ...readRow(held.row_json), ...p.partial } as Row;
    const json = stored(row);
    tx.run(S.put, { chatId: p.chatId, json });
    return readRow(json);
  },

  remove: (tx, p: { chatId: string }) => {
    tx.run(S.remove, p);
  },

  get: (tx, p: { chatId: string }): Row | null => {
    const held = tx.get(S.get, p);
    return held === undefined ? null : readRow(held.row_json);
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
  count: (tx, ask: Pick<ListAsk, 'query' | 'now'>): { count: number; capped: boolean } => {
    const ids = new Set<unknown>();
    for (const part of partsOf(ask.query)) {
      const params = {
        ...filterParams(ask.query.filters),
        ...partParams(part, ask.now),
        n: COUNT_CAP + 1,
      };
      for (const r of tx.all(COUNT_STATEMENT, bind(sqlOf(COUNT_STATEMENT), params)))
        ids.add(r.chat_id);
    }
    return { count: Math.min(ids.size, COUNT_CAP), capped: ids.size > COUNT_CAP };
  },
});
