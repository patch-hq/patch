// The chat query as SQL (spec/04 § Chat query): what is in a section, which filters apply, and the order chats
// come in, written once as statements. Sorts and cursors never build SQL at run time: every combination that
// can be asked is registered here when the module loads, so the query-plan test sees all of it.
//
// A section is a few `Part`s, each one state of a chat (see `chats.state`) with what else must hold. A sort is a
// list of key parts, and a cursor is the key of the last row sent; the next page is the rows after that key.

import type { ChatQuery, ChatSection } from '@patch/wire';
import { defineStatements } from './db/registry.js';
import {
  LEAD_SORTS,
  SORTS,
  primary,
  type Dir,
  type Key,
  type SortBy,
  type Value,
} from './roster-keys.js';

export { SNOOZE_COMPLETE, type SortBy, type Value } from './roster-keys.js';

export type Phase = 'pinned' | 'rest' | 'any';
export type Lead = 'state' | 'folder' | 'job' | 'ids';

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

/** The key a phase orders by, ending in the chat id that makes it total. */
export function keysOf(phase: Phase, by: SortBy, dir: Dir): Key[] {
  return [
    ...(phase === 'pinned'
      ? [{ sql: 'coalesce(pinned_at, -1)', dir: 'desc', kind: 'number' } as Key]
      : []),
    ...primary(by, dir),
    { sql: 'chat_id', dir: 'asc', kind: 'text' },
  ];
}

/** Negative when key `a` comes first. */
export function compareKeys(keys: Key[], a: Value[], b: Value[]): number {
  for (let i = 0; i < keys.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    const order = x < y ? -1 : 1;
    return keys[i]!.dir === 'asc' ? order : -order;
  }
  return 0;
}

export function leadsFor(by: SortBy, dir: Dir, phase: Phase): boolean {
  return LEAD_SORTS.has(by) && dir === 'desc' && phase !== 'pinned';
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
  ids: 'chat_id IN (SELECT value FROM json_each(:ids))',
};

/** The chats a search found are read by id, and only then ordered: however long the section, it is not walked. */
const FROM: Record<Lead, string> = {
  state: 'chats',
  folder: 'chats',
  job: 'chats',
  ids: 'chats INDEXED BY sqlite_autoindex_chats_1',
};

const PHASE: Record<Phase, string> = {
  pinned: 'pinned = 1',
  rest: 'coalesce(pinned, 0) = 0',
  any: '1',
};

/** The rows strictly after the cursor's key. */
function after(keys: Key[]): string {
  const terms = keys.map((k, i) => {
    const equal = keys.slice(0, i).map((e, j) => `${e.sql} = :k${j}`);
    return `(${[...equal, `${k.sql} ${k.dir === 'desc' ? '<' : '>'} :k${i}`].join(' AND ')})`;
  });
  return `(:hasCursor = 0 OR ${terms.join(' OR ')})`;
}

function listSql(phase: Phase, lead: Lead, by: SortBy, dir: Dir): string {
  const keys = keysOf(phase, by, dir);
  const first = keys[0]!;
  // An index can seek to the cursor on a plain bound; the keyset test below is what makes the page exact.
  const seek = phase === 'pinned' ? '' : `AND ${first.sql} ${dir === 'desc' ? '<=' : '>='} :k0`;
  return `SELECT row_json, ${keys.map((k, i) => `${k.sql} AS k${i}`).join(', ')} FROM ${FROM[lead]}
    WHERE ${LEAD[lead]} AND ${WHERE} AND ${PHASE[phase]} ${seek} AND ${after(keys)}
    ORDER BY ${keys.map((k) => `${k.sql} ${k.dir}`).join(', ')} LIMIT :n`;
}

const statements: Record<string, string> = {
  count: `SELECT chat_id FROM chats WHERE ${LEAD.state} AND ${WHERE} LIMIT :n`,
  countIds: `SELECT chat_id FROM ${FROM.ids} WHERE ${LEAD.ids} AND ${WHERE} LIMIT :n`,
};
for (const by of SORTS) {
  for (const dir of ['desc', 'asc'] as const) {
    for (const phase of ['pinned', 'rest', 'any'] as const) {
      statements[`${phase}.state.${by}.${dir}`] = listSql(phase, 'state', by, dir);
      statements[`${phase}.ids.${by}.${dir}`] = listSql(phase, 'ids', by, dir);
      if (!leadsFor(by, dir, phase)) continue;
      statements[`${phase}.folder.${by}.${dir}`] = listSql(phase, 'folder', by, dir);
      statements[`${phase}.job.${by}.${dir}`] = listSql(phase, 'job', by, dir);
    }
  }
}

export const Q = defineStatements('roster.query', statements);

export function listStatement(phase: Phase, lead: Lead, by: SortBy, dir: Dir): string {
  return Q[`${phase}.${lead}.${by}.${dir}`]!;
}

export const COUNT_STATEMENT = Q.count!;
export const COUNT_IDS_STATEMENT = Q.countIds!;
