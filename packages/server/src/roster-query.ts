// The chat query as SQL (spec/04 § Chat query): what is in a section, which filters apply, and the order chats
// come in, written once as statements. Sorts and cursors never build SQL at run time: every combination that
// can be asked is registered here when the module loads, so the query-plan test sees all of it.
//
// A section is a few `Part`s, each one state of a chat (see `chats.state`) with what else must hold. A sort is a
// list of key parts, and a cursor is the key of the last row sent; the next page is the rows after that key.

import type { ChatQuery, ChatSection, ChatSortKey } from '@patch/wire';
import { defineStatements } from './db/registry.js';

/** `SNOOZE_UNTIL_COMPLETE` in the wire package, repeated so a worker thread need not load the wire schemas; a test holds them equal. */
export const SNOOZE_COMPLETE = 8_640_000_000_000_000;

export type Value = number | string | null;
export type Phase = 'pinned' | 'rest' | 'any';
export type Lead = 'state' | 'folder' | 'job';

/** A set of chats in one state: whether they are snoozed (0 either, 1 yes, 2 no), only pinned, only job runs. */
export interface Part {
  state: 'special' | 'normal' | 'hidden' | 'archived' | 'deleted';
  snooze: 0 | 1 | 2;
  pinned: 0 | 1;
  job: 0 | 1;
}

const part = (state: Part['state'], over: Partial<Part> = {}): Part => ({
  state,
  snooze: 0,
  pinned: 0,
  job: 0,
  ...over,
});

/** The parts of each section, as `inSection` in the old query defines them. Special threads are in `active` and `all` only. */
const SECTION_PARTS: Record<ChatSection, Part[]> = {
  active: [part('special'), part('normal', { snooze: 2 })],
  pinned: [part('normal', { snooze: 2, pinned: 1 })],
  hidden: [part('hidden')],
  snoozed: [part('normal', { snooze: 1 })],
  archived: [part('archived')],
  deleted: [part('deleted')],
  automations: [
    part('normal', { job: 1 }),
    part('hidden', { job: 1 }),
    part('archived', { job: 1 }),
  ],
  all: [part('special'), part('normal'), part('hidden'), part('archived')],
};

export function partsOf(query: Pick<ChatQuery, 'section'>): Part[] {
  const sections = Array.isArray(query.section) ? query.section : [query.section];
  const seen = new Map(
    sections.flatMap((s) => SECTION_PARTS[s]).map((p) => [JSON.stringify(p), p]),
  );
  return [...seen.values()];
}

interface Key {
  sql: string;
  dir: 'asc' | 'desc';
  /** Chats with no value come last, whichever way the key runs. */
  nullable: boolean;
}

const key = (sql: string, dir: Key['dir'], nullable = false): Key => ({ sql, dir, nullable });
const ACTIVITY = key('last_user_activity', 'desc');

export type SortBy = Exclude<ChatSortKey, 'relevance'>;

function primary(by: SortBy, dir: Key['dir']): Key[] {
  switch (by) {
    case 'archivedAt':
      return [key('archived_at', dir, true), ACTIVITY];
    case 'deletedAt':
      return [key('deleted_at', dir, true), ACTIVITY];
    case 'snoozedUntil':
      return [
        key(
          `CASE WHEN snoozed_until IS NULL OR snoozed_until = ${SNOOZE_COMPLETE} THEN NULL ELSE snoozed_until END`,
          dir,
          true,
        ),
      ];
    case 'lastActivity':
      return [key('last_user_activity', dir)];
    case 'created':
      return [key('created_at', dir, true), ACTIVITY];
    case 'name':
      return [key('name_key', dir, true)];
    case 'messages':
      return [key('message_count', dir, true)];
    case 'project':
      return [key('project_key', dir), key('last_updated', 'desc')];
    case 'updated':
      return [key('last_updated', dir)];
  }
}

/** The key a phase orders by, ending in the chat id that makes it total. */
export function keysOf(phase: Phase, by: SortBy, dir: Key['dir']): Key[] {
  return [
    ...(phase === 'pinned' ? [key('pinned_at', 'desc', true)] : []),
    ...primary(by, dir),
    key('chat_id', 'asc'),
  ];
}

/** Negative when key `a` comes first. */
export function compareKeys(keys: Key[], a: Value[], b: Value[]): number {
  for (let i = 0; i < keys.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (x === null) return 1;
    if (y === null) return -1;
    const order = x < y ? -1 : 1;
    return keys[i]!.dir === 'asc' ? order : -order;
  }
  return 0;
}

const SORTS = [
  'archivedAt',
  'deletedAt',
  'snoozedUntil',
  'lastActivity',
  'created',
  'name',
  'messages',
  'project',
  'updated',
] as const satisfies readonly SortBy[];

/** The two sorts with an index to read in order; a folder or a job leads only for these, newest first. */
const INDEXED: ReadonlySet<SortBy> = new Set(['updated', 'lastActivity']);

export function leadsFor(by: SortBy, dir: Key['dir'], phase: Phase): boolean {
  return INDEXED.has(by) && dir === 'desc' && phase !== 'pinned';
}

const SNOOZED = `coalesce(snoozed_until > :now AND status = 'active' AND coalesce(snooze_shown, 0) = 0, 0)`;

const range = (column: string, name: string): string =>
  `(:${name}Has = 0 OR (${column} IS NOT NULL AND (:${name}From IS NULL OR ${column} >= :${name}From) AND (:${name}To IS NULL OR ${column} <= :${name}To)))`;

/** A section's part and the query's filters. Each filter is off when its parameter is null (or 0). */
const WHERE = [
  'state = :state',
  `(:snooze = 0 OR (:snooze = 1 AND ${SNOOZED}) OR (:snooze = 2 AND NOT ${SNOOZED}))`,
  '(:onlyPinned = 0 OR pinned = 1)',
  '(:onlyJob = 0 OR job_id IS NOT NULL)',
  `(:folders IS NULL OR (state <> 'special' AND folder IN (SELECT value FROM json_each(:folders))))`,
  '(:hosts IS NULL OR host_id IN (SELECT value FROM json_each(:hosts)))',
  '(:filterPinned IS NULL OR coalesce(pinned, 0) = :filterPinned)',
  `(:statuses IS NULL OR coalesce(chat_state, '') IN (SELECT value FROM json_each(:statuses)))`,
  '(:autoAny = 0 OR job_id IS NOT NULL)',
  '(:autoNone = 0 OR job_id IS NULL)',
  `(:jobs IS NULL OR coalesce(job_id, '') IN (SELECT value FROM json_each(:jobs)))`,
  range('message_count', 'messages'),
  range('archived_at', 'archived'),
  range('deleted_at', 'deletedAt'),
  range('last_user_activity', 'activity'),
  range('created_at', 'created'),
].join('\n  AND ');

const LEAD: Record<Lead, string> = {
  state: '1',
  folder: 'folder = :folder',
  job: 'job_id = :job',
};

const PHASE: Record<Phase, string> = {
  pinned: 'pinned = 1',
  rest: 'coalesce(pinned, 0) = 0',
  any: '1',
};

/** The rows strictly after the cursor's key. Nulls are last, so after a value come smaller values and nulls. */
function after(keys: Key[]): string {
  const terms = keys.map((k, i) => {
    const equal = keys.slice(0, i).map((e, j) => `${e.sql} IS :k${j}`);
    const beyond = k.dir === 'desc' ? `${k.sql} < :k${i}` : `${k.sql} > :k${i}`;
    const past = k.nullable ? `(${beyond} OR ${k.sql} IS NULL)` : beyond;
    return `(${[...equal, `(:k${i} IS NOT NULL AND ${past})`].join(' AND ')})`;
  });
  return `(:hasCursor = 0 OR ${terms.join(' OR ')})`;
}

const order = (k: Key): string =>
  k.nullable ? `${k.sql} IS NULL, ${k.sql} ${k.dir}` : `${k.sql} ${k.dir}`;

function listSql(phase: Phase, lead: Lead, by: SortBy, dir: Key['dir']): string {
  const keys = keysOf(phase, by, dir);
  const first = keys[0]!;
  // An index can seek to the cursor on a plain bound; the keyset test below is what makes the page exact.
  const seek =
    INDEXED.has(by) && phase !== 'pinned'
      ? `AND ${first.sql} ${dir === 'desc' ? '<=' : '>='} :k0`
      : '';
  return `SELECT row_json, ${keys.map((k, i) => `${k.sql} AS k${i}`).join(', ')} FROM chats
    WHERE ${LEAD[lead]} AND ${WHERE} AND ${PHASE[phase]} ${seek} AND ${after(keys)}
    ORDER BY ${keys.map(order).join(', ')} LIMIT :n`;
}

const statements: Record<string, string> = {
  count: `SELECT chat_id FROM chats WHERE ${LEAD.state} AND ${WHERE} LIMIT :n`,
};
for (const by of SORTS) {
  for (const dir of ['desc', 'asc'] as const) {
    for (const phase of ['pinned', 'rest', 'any'] as const) {
      statements[`${phase}.state.${by}.${dir}`] = listSql(phase, 'state', by, dir);
      if (!leadsFor(by, dir, phase)) continue;
      statements[`${phase}.folder.${by}.${dir}`] = listSql(phase, 'folder', by, dir);
      statements[`${phase}.job.${by}.${dir}`] = listSql(phase, 'job', by, dir);
    }
  }
}

export const Q = defineStatements('roster.query', statements);

export function listStatement(phase: Phase, lead: Lead, by: SortBy, dir: Key['dir']): string {
  return Q[`${phase}.${lead}.${by}.${dir}`]!;
}

export const COUNT_STATEMENT = Q.count!;
