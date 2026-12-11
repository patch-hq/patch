// The chat query, as the server answers it (spec/04 § Chat query). Two
// definitions live here and nowhere else: what is in a section or passes a
// filter (`matches`), and the order chats come in (`rankOf`). The registry,
// the paged query, the section counts, bulk actions and search all read them.
import {
  folderName,
  isReservedSpecialThread,
  isSnoozeUntilComplete,
  type ChatQuery,
  type ChatSection,
  type ChatSort,
  type TimeRange,
} from '@patch/wire';
import type { ChatSummary } from './chat-registry.js';

/** What a section needs from outside the row: whether a snooze is in force now. */
export interface QueryClock {
  isSnoozed(chat: ChatSummary): boolean;
}

const isHidden = (c: ChatSummary): boolean => c.hidden && c.status === 'active';

/** Whether `chat` is in `section`. Special threads are in `active` and `all` only. */
export function inSection(c: ChatSummary, section: ChatSection, clock: QueryClock): boolean {
  if (isReservedSpecialThread(c.chatId)) return section === 'active' || section === 'all';
  const deleted = c.status === 'deleted';
  switch (section) {
    case 'deleted':
      return deleted;
    case 'all':
      return !deleted;
    case 'automations':
      return !deleted && c.jobId !== null;
    case 'archived':
      return c.status === 'archived';
    case 'hidden':
      return isHidden(c);
    case 'snoozed':
      return !isHidden(c) && clock.isSnoozed(c);
    case 'active':
      return !deleted && c.status !== 'archived' && !isHidden(c) && !clock.isSnoozed(c);
    case 'pinned':
      return c.pinned && inSection(c, 'active', clock);
  }
}

export function sectionsOf(query: Pick<ChatQuery, 'section'>): ChatSection[] {
  return Array.isArray(query.section) ? query.section : [query.section];
}

const inRange = (value: number | undefined, r: TimeRange): boolean =>
  value !== undefined &&
  (r.from === undefined || value >= r.from) &&
  (r.to === undefined || value <= r.to);

/** The section and filters of a query; `text` is the text matcher's business. */
export function matches(c: ChatSummary, query: ChatQuery, clock: QueryClock): boolean {
  if (!sectionsOf(query).some((s) => inSection(c, s, clock))) return false;
  const f = query.filters;
  if (f === undefined) return true;
  // Special threads are not projects' chats: they match no folder.
  if (f.folders && (isReservedSpecialThread(c.chatId) || !f.folders.includes(c.folder)))
    return false;
  if (f.hostIds && !f.hostIds.includes(c.hostId)) return false;
  if (f.pinned !== undefined && c.pinned !== f.pinned) return false;
  if (f.statuses && !f.statuses.includes(c.chatStatus?.state ?? '')) return false;
  if (f.automation === 'any' && c.jobId === null) return false;
  if (f.automation === 'none' && c.jobId !== null) return false;
  if (typeof f.automation === 'object' && !f.automation.jobIds.includes(c.jobId ?? '')) {
    return false;
  }
  if (f.messages && !inRange(c.messageCount, { from: f.messages.min, to: f.messages.max })) {
    return false;
  }
  if (f.archivedAt && !inRange(c.archivedAt, f.archivedAt)) return false;
  if (f.deletedAt && !inRange(c.deletedAt, f.deletedAt)) return false;
  if (f.lastUserActivity && !inRange(c.lastUserActivity, f.lastUserActivity)) return false;
  if (f.createdAt && !inRange(c.createdAt, f.createdAt)) return false;
  return true;
}

/** How well a chat matched the query's text; the order `relevance` sorts by. */
export type Relevance = (chatId: string) => number;

type Value = number | string | null;
/** A chat's place in the order: compared part by part, in `RankPart` directions. */
export type SortKey = Value[];

interface RankPart {
  value: (c: ChatSummary, relevance: Relevance) => Value;
  dir: 'asc' | 'desc';
}

const part = (value: RankPart['value'], dir: RankPart['dir']): RankPart => ({ value, dir });

/** Where chats with no value for the primary sort fall, and what orders them: most recent activity first. */
const lastActivity = part((c) => c.lastUserActivity, 'desc');

const updated = (dir: RankPart['dir']): RankPart => part((c) => c.lastUpdated, dir);

/** The parts a sort key orders by, before the pinned grouping and the chat id that make it total. */
function primaryParts(by: ChatSort['by'], dir: RankPart['dir']): RankPart[] {
  switch (by) {
    case 'archivedAt':
      return [part((c) => c.archivedAt ?? null, dir), lastActivity];
    case 'deletedAt':
      return [part((c) => c.deletedAt ?? null, dir), lastActivity];
    case 'snoozedUntil':
      return [
        part(
          (c) =>
            c.snoozedUntil === null || isSnoozeUntilComplete(c.snoozedUntil)
              ? null
              : c.snoozedUntil,
          dir,
        ),
      ];
    case 'lastActivity':
      return [part((c) => c.lastUserActivity, dir)];
    case 'created':
      return [part((c) => c.createdAt ?? null, dir), lastActivity];
    case 'name':
      return [part((c) => c.name?.toLowerCase() ?? null, dir)];
    case 'messages':
      return [part((c) => c.messageCount ?? null, dir)];
    case 'project':
      return [part((c) => folderName(c.folder).toLowerCase(), dir), updated('desc')];
    case 'updated':
      return [updated(dir)];
    case 'relevance':
      return [
        part((c, relevance) => relevance(c.chatId), dir),
        part((c) => (c.status === 'active' && !c.hidden ? 1 : 0), 'desc'),
        updated('desc'),
      ];
  }
}

/** The sort a query asks for, or the default one: a search ranks by relevance, a list is pinned then recent. */
export function sortOf(query: ChatQuery): ChatSort {
  return (
    query.sort ??
    (query.text !== undefined ? { by: 'relevance' } : { by: 'updated', pinnedFirst: true })
  );
}

export interface Rank {
  /** How many parts a key has. */
  size: number;
  keyOf(c: ChatSummary): SortKey;
  /** Negative when `a` comes first. A missing value comes last whichever way the key runs. */
  compare(a: SortKey, b: SortKey): number;
}

export function rankOf(query: ChatQuery, relevance: Relevance = () => 0): Rank {
  const sort = sortOf(query);
  const parts: RankPart[] = [
    ...(sort.pinnedFirst === true
      ? [part((c) => (c.pinned ? 0 : 1), 'asc'), part((c) => c.pinnedAt, 'desc')]
      : []),
    ...primaryParts(sort.by, sort.dir ?? 'desc'),
    part((c) => c.chatId, 'asc'),
  ];
  return {
    size: parts.length,
    keyOf: (c) => parts.map((p) => p.value(c, relevance)),
    compare: (a, b) => {
      for (let i = 0; i < parts.length; i++) {
        const x = a[i]!;
        const y = b[i]!;
        if (x === y) continue;
        if (x === null) return 1;
        if (y === null) return -1;
        const order = x < y ? -1 : 1;
        return parts[i]!.dir === 'asc' ? order : -order;
      }
      return 0;
    },
  };
}

/** The rows after `after` (all of them when absent), each with its key, in order. */
export function rankRows(
  rows: ChatSummary[],
  rank: Rank,
  after?: SortKey,
): Array<{ row: ChatSummary; key: SortKey }> {
  const keyed = rows.map((row) => ({ row, key: rank.keyOf(row) }));
  const rest = after === undefined ? keyed : keyed.filter((k) => rank.compare(k.key, after) > 0);
  return rest.sort((a, b) => rank.compare(a.key, b.key));
}

/** `rows` in the order the query asks for, when it has no text to rank by. */
export function ordered(rows: ChatSummary[], query: ChatQuery): ChatSummary[] {
  return rankRows(rows, rankOf(query)).map((k) => k.row);
}
