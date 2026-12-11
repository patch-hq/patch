// What the Chats roster means across rows, kept in step with `chatStore.chats`
// one changed row at a time. A commit hands `patch` the ids it touched; each is
// re-faceted, and only a row whose facet moved changes the buckets, so a
// streamed token (a `lastSeq` or preview bump) costs one comparison.
//
// This is the only place that decides which section a chat is in, what order a
// section is in, which chats need attention, and which titles are shared by
// several hosts. Consumers read it and subscribe to the channel they care about.

import React from 'react';
import { AppState } from 'react-native';
import { needsAttention } from '../lib/attentionQueue';
import { isContinued } from '../lib/chatThreads';
import {
  SPECIAL_THREAD_IDS,
  inSnoozedSection,
  projectSnoozeLine,
  type ChatSearchSection,
} from '@patch/wire';
import { deriveBadge, folderGroupKey, type DisplayBadge } from '@patch/wire';
import { isHidden, type ChatRow } from './types';
import { deriveChatTitle } from '../lib/labels';

/** Hidden and archived chats are in no list here: the lifecycle screens hold their own pages of them. */
type Section = 'manager' | 'pinned' | 'folders' | 'snoozed' | 'hidden' | 'archived';
/**
 * What a subscriber can wait on: `structure` (which chats are listed where, and in what order), `status` (badge
 * and attention), `titles` (names and hosts), `recent` (the chats the feed follows) and `ready` (what the
 * status-bar chip and the Unread widget say).
 */
type Channel = 'structure' | 'status' | 'titles' | 'recent' | 'ready';
const CHANNELS: readonly Channel[] = ['structure', 'status', 'titles', 'recent', 'ready'];

function perChannel<T>(make: (channel: Channel) => T): Record<Channel, T> {
  return Object.fromEntries(CHANNELS.map((c) => [c, make(c)])) as Record<Channel, T>;
}

/** The facet fields each channel's subscribers read; a change to any of them is that channel's change. */
const FIELDS: Partial<Record<Channel, readonly (keyof Facet)[]>> = {
  structure: ['section', 'folder', 'key'],
  status: ['badge', 'pending', 'attention'],
  titles: ['name', 'title', 'hostId'],
};
type Rows = Readonly<Record<string, ChatRow>>;

/** How many of the most recently active chats the phone follows besides its offline copy. */
export const RECENT_CHATS = 30;

/** Everything about a row that the list, the chip or the host label read. */
interface Facet {
  section: Section | null;
  folder: string;
  /** Ascending order within its bucket; the chat id breaks ties. */
  key: number;
  badge: DisplayBadge;
  pending: boolean;
  attention: boolean;
  /** Needs attention and drawn in Pinned or a folder: what the status-bar chip counts. */
  ready: boolean;
  recency: number;
  name: string | null;
  title: string;
  hostId: string;
  /** The chat that continues this one, whose answer decides whether this one is listed. */
  into: string | undefined;
}

function sectionKey(section: Section, row: ChatRow): number {
  switch (section) {
    case 'pinned':
      return -(row.pinnedAt ?? 0);
    case 'folders':
      return -row.lastUserActivity;
    case 'snoozed':
      return row.snoozedUntil ?? 0;
    case 'manager':
    case 'hidden':
    case 'archived':
      return 0;
  }
}

/** The section a row is drawn under in the normal list. */
export function sectionOf(row: ChatRow, now: number = Date.now()): ChatSearchSection {
  if (row.chatId === SPECIAL_THREAD_IDS.manager) return 'manager';
  if (row.status === 'archived') return 'archived';
  if (isHidden(row)) return 'hidden';
  if (inSnoozedSection(row, now)) return 'snoozed';
  if (row.pinned) return 'pinned';
  return 'folders';
}

function facetOf(row: ChatRow, rows: Rows, now: number): Facet {
  // A row known only from a reconnecting host's re-announcement has no status yet.
  const listed = row.awaitingState !== true && row.status !== 'deleted' && !isContinued(row, rows);
  const section = listed ? sectionOf(row, now) : null;
  const badge = deriveBadge(row);
  return {
    section,
    folder: row.folder,
    key: section === null ? 0 : sectionKey(section, row),
    badge,
    pending: row.chatStatus === undefined,
    attention: needsAttention(row),
    ready: needsAttention(row) && (section === 'pinned' || section === 'folders'),
    recency: -row.lastUserActivity,
    name: row.name,
    title: deriveChatTitle(row),
    hostId: row.hostId,
    into: row.continuedIn,
  };
}

function sameFacet(a: Facet, b: Facet): boolean {
  for (const k in a) if (a[k as keyof Facet] !== b[k as keyof Facet]) return false;
  return true;
}

const facets = new Map<string, Facet>();
const sections: Record<'pinned' | 'snoozed', string[]> = { pinned: [], snoozed: [] };
const folders = new Map<string, string[]>();
const readyIds: string[] = [];
const continuedBy = new Map<string, Set<string>>();
/** Per project, its chats that are snoozed. */
const snoozedBy = new Map<string, Set<string>>();
let manager: string | null = null;
const attention = new Set<string>();
const hostsByTitle = new Map<string, Map<string, number>>();
let recent: { id: string; at: number }[] = [];
let latest: Rows = {};
const versions = perChannel(() => 0);
const listeners = perChannel(() => new Set<() => void>());

const projectKey = (f: Facet): string => folderGroupKey(f.hostId, f.folder);

function bucketOf(f: Facet): string[] | null {
  switch (f.section) {
    case 'pinned':
    case 'snoozed':
      return sections[f.section];
    case 'folders': {
      const key = projectKey(f);
      let list = folders.get(key);
      if (list === undefined) folders.set(key, (list = []));
      return list;
    }
    default:
      return null;
  }
}

function compare(aId: string, aKey: number, bId: string, bKey: number): number {
  return aKey - bKey || (aId < bId ? -1 : aId > bId ? 1 : 0);
}

const byKey = (f: Facet): number => f.key;
const byRecency = (f: Facet): number => f.recency;

function positionIn(
  list: readonly string[],
  id: string,
  key: number,
  keyOf: (f: Facet) => number = byKey,
): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const other = list[mid]!;
    if (compare(other, keyOf(facets.get(other)!), id, key) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function join(map: Map<string, Set<string>>, key: string, id: string): void {
  map.set(key, (map.get(key) ?? new Set<string>()).add(id));
}

function leave(map: Map<string, Set<string>>, key: string, id: string): void {
  const ids = map.get(key);
  if (ids?.delete(id) === true && ids.size === 0) map.delete(key);
}

function remove(id: string, f: Facet): void {
  if (f.section === 'manager') manager = null;
  const list = bucketOf(f);
  if (list !== null) {
    list.splice(positionIn(list, id, f.key), 1);
    if (f.section === 'folders' && list.length === 0) folders.delete(projectKey(f));
  }
  attention.delete(id);
  if (f.into !== undefined) leave(continuedBy, f.into, id);
  if (f.section === 'snoozed') leave(snoozedBy, projectKey(f), id);
  if (f.ready) readyIds.splice(positionIn(readyIds, id, f.recency, byRecency), 1);
  const hosts = hostsByTitle.get(f.title);
  if (hosts !== undefined) {
    const left = (hosts.get(f.hostId) ?? 0) - 1;
    if (left > 0) hosts.set(f.hostId, left);
    else hosts.delete(f.hostId);
    if (hosts.size === 0) hostsByTitle.delete(f.title);
  }
}

function add(id: string, f: Facet): void {
  if (f.section === 'manager') manager = id;
  const list = bucketOf(f);
  if (list !== null) list.splice(positionIn(list, id, f.key), 0, id);
  if (f.attention) attention.add(id);
  if (f.into !== undefined) join(continuedBy, f.into, id);
  if (f.section === 'snoozed') join(snoozedBy, projectKey(f), id);
  if (f.ready) readyIds.splice(positionIn(readyIds, id, f.recency, byRecency), 0, id);
  const hosts = hostsByTitle.get(f.title) ?? new Map<string, number>();
  hosts.set(f.hostId, (hosts.get(f.hostId) ?? 0) + 1);
  hostsByTitle.set(f.title, hosts);
}

function topRecent(rows: Rows): { id: string; at: number }[] {
  return Object.values(rows)
    .map((r) => ({ id: r.chatId, at: r.lastUpdated }))
    .sort((x, y) => y.at - x.at)
    .slice(0, RECENT_CHATS);
}

/** Track `id`'s `lastUpdated` (undefined: gone); true when the set of recent chats changed. */
function noteUpdated(id: string, at: number | undefined, rows: Rows): boolean {
  const i = recent.findIndex((r) => r.id === id);
  // A chat leaving the set, or falling within it, may let a chat outside it in: look again.
  if (i >= 0 && (at === undefined || at < recent[i]!.at)) {
    recent = topRecent(rows);
    return at === undefined || !recent.some((r) => r.id === id);
  }
  if (at === undefined) return false;
  if (i < 0 && recent.length >= RECENT_CHATS && at <= recent[recent.length - 1]!.at) return false;
  if (i >= 0) recent.splice(i, 1);
  const to = recent.findIndex((r) => r.at < at);
  recent.splice(to < 0 ? recent.length : to, 0, { id, at });
  if (recent.length > RECENT_CHATS) recent.pop();
  return i < 0;
}

let wake: ReturnType<typeof setTimeout> | null = null;

/** Snoozed is derived from the clock (spec/04 § Snooze): one timer, for the earliest wake. */
function armWake(): void {
  if (wake !== null) clearTimeout(wake);
  wake = null;
  const first = sections.snoozed[0];
  if (first === undefined) return;
  const delay = facets.get(first)!.key - Date.now() + 1;
  wake = setTimeout(wakeDue, Math.min(Math.max(delay, 0), 2 ** 31 - 1));
}

function wakeDue(): void {
  const now = Date.now();
  const due = sections.snoozed.filter((id) => facets.get(id)!.key <= now);
  patch(due, latest);
  armWake();
}

/** Re-facet `ids` against `rows` (the chat store's rows once they are committed). */
export function patch(ids: Iterable<string>, rows: Rows): void {
  latest = rows;
  const now = Date.now();
  const touched = new Set(ids);
  for (const id of [...touched])
    for (const earlier of continuedBy.get(id) ?? []) touched.add(earlier);
  const changed = perChannel(() => false);
  for (const id of touched) {
    const row = rows[id];
    const prev = facets.get(id);
    if (row === undefined) {
      if (prev === undefined) continue;
      remove(id, prev);
      facets.delete(id);
      changed.structure = changed.status = changed.titles = true;
      changed.ready ||= prev.ready;
      changed.recent = noteUpdated(id, undefined, rows) || changed.recent;
      continue;
    }
    changed.recent = noteUpdated(id, row.lastUpdated, rows) || changed.recent;
    // The ready surfaces show a ready chat's preview and time, which no facet holds.
    changed.ready ||= prev?.ready === true;
    const next = facetOf(row, rows, now);
    if (prev !== undefined && sameFacet(prev, next)) continue;
    if (prev !== undefined) remove(id, prev);
    facets.set(id, next);
    add(id, next);
    for (const channel of CHANNELS) {
      const fields = FIELDS[channel];
      if (fields !== undefined && (prev === undefined || fields.some((k) => prev[k] !== next[k]))) {
        changed[channel] = true;
      }
    }
    changed.ready ||= next.ready;
  }
  if (changed.structure) armWake();
  for (const channel of Object.keys(changed) as Channel[]) {
    if (!changed[channel]) continue;
    versions[channel]++;
    for (const fn of [...listeners[channel]]) fn();
  }
}

export function subscribe(channel: Channel, fn: () => void): () => void {
  listeners[channel].add(fn);
  return () => void listeners[channel].delete(fn);
}

const subscribers = perChannel((channel) => (fn: () => void) => subscribe(channel, fn));

/** `select()` of the index, re-read whenever `channel` moves; the component renders again only when the answer differs. */
export function useRoster<T>(select: () => T, channel: Channel = 'structure'): T {
  return React.useSyncExternalStore(subscribers[channel], select);
}

/** A marker that changes whenever `channel` does, for memoising what is built from the index. */
export function useRosterVersion(channel: Channel = 'structure', enabled = true): number {
  return useRoster(() => (enabled ? versions[channel] : 0), channel);
}

/** Manager, Pinned, then each project folder A→Z: the lists the swipe order is made of. */
function swipeLists(): (readonly string[])[] {
  return [
    manager === null ? [] : [manager],
    sections.pinned,
    ...roster.folders().map(([, ids]) => ids),
  ];
}

/** A folder on one host: what a project card holds. */
export interface Project {
  key: string;
  hostId: string;
  folder: string;
}

/** A→Z by path, then host. */
export function byProject(a: Project, b: Project): number {
  return (
    (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0) ||
    (a.hostId < b.hostId ? -1 : a.hostId > b.hostId ? 1 : 0)
  );
}

function byPath<T extends Iterable<string>>(groups: Map<string, T>): [Project, T][] {
  return [...groups.entries()]
    .map(([key, ids]): [Project, T] => {
      const { hostId, folder } = facets.get([...ids][0]!)!;
      return [{ key, hostId, folder }, ids];
    })
    .sort(([a], [b]) => byProject(a, b));
}

export const roster = {
  manager: (): string | null => manager,
  sectionOf: (id: string): Section | null => facets.get(id)?.section ?? null,
  pinned: (): readonly string[] => sections.pinned,
  snoozed: (): readonly string[] => sections.snoozed,
  /** The projects (a folder on a host) and their chats, A→Z by path, then host. */
  folders: (): [Project, readonly string[]][] => byPath(folders),
  attention: (): ReadonlySet<string> => attention,
  /** The chats the status-bar chip and the Unread widget show, in the attention queue's order. */
  ready: (): readonly string[] => readyIds,
  recent: (): string[] => recent.map((r) => r.id),
  /** The chats the user can swipe between, in the Chats tab's top-to-bottom order. */
  order: (): string[] => swipeLists().flat(),
  /** The chats either side of `id` in that order; null at an end or when `id` is outside it. */
  neighbours: (id: string): { prev: string | null; next: string | null } => {
    const f = facets.get(id);
    const lists = swipeLists();
    const at =
      f?.section === 'manager'
        ? 0
        : f?.section === 'pinned'
          ? 1
          : f?.section === 'folders'
            ? 2 + roster.folders().findIndex(([p]) => p.key === projectKey(f))
            : -1;
    if (f === undefined || at < 0) return { prev: null, next: null };
    const list = lists[at]!;
    const i = positionIn(list, id, f.key);
    const before =
      i > 0
        ? list[i - 1]
        : lists
            .slice(0, at)
            .reverse()
            .find((l) => l.length > 0)
            ?.at(-1);
    const after =
      i < list.length - 1 ? list[i + 1] : lists.slice(at + 1).find((l) => l.length > 0)?.[0];
    return { prev: before ?? null, next: after ?? null };
  },
  /** The projects with chats in Snoozed, A→Z. */
  snoozedFolders: (): Project[] => byPath(snoozedBy).map(([p]) => p),
  /** A project's "2 snoozed / back Thu 11:00" row, or null when none of its chats is snoozed. */
  projectSnooze: (project: Project): { count: string; back: string } | null =>
    projectSnoozeLine([...(snoozedBy.get(project.key) ?? [])].map((id) => latest[id]!)),
  isAmbiguous: (title: string): boolean => (hostsByTitle.get(title)?.size ?? 0) > 1,
};

/** The ids whose row differs between two rosters: one reference comparison per chat. */
function moved(next: Rows, prev: Rows): string[] {
  const ids = Object.keys(next).filter((id) => next[id] !== prev[id]);
  for (const id of Object.keys(prev)) if (next[id] === undefined) ids.push(id);
  return ids;
}

/**
 * Keep the index in step with `store`'s rows. The store patches the index itself when it commits rows in place;
 * this catches a roster swapped in whole, and gives the index its start.
 */
export function followRows(store: {
  getState(): { chats: Rows };
  subscribe(listener: (state: { chats: Rows }, prev: { chats: Rows }) => void): () => void;
}): void {
  patch(Object.keys(store.getState().chats), store.getState().chats);
  store.subscribe((state, prev) => {
    if (state.chats === prev.chats) return;
    patch(moved(state.chats, prev.chats), state.chats);
  });
  AppState.addEventListener('change', (state) => {
    if (state === 'active') wakeDue();
  });
}
