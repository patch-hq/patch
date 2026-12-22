// Global chat search (spec/03 § Chat search, spec/14 § Sidebar): the pure half
// of the sidebar's search — when a query is sent, and how a hit's age and meta
// line read.

import {
  CHAT_SEARCH_MIN_QUERY,
  errorCopy,
  searchFilterOf,
  type ChatSearchFilter,
  type ChatSearchHit,
} from '@patch/wire';

/** The trimmed query, or null when it is too short to send. */
export function searchableQuery(raw: string): string | null {
  const q = raw.trim();
  return q.length >= CHAT_SEARCH_MIN_QUERY ? q : null;
}

export const SEARCH_WAITS = 'Searches when you’re back online';

/** What a search failure says: the server answered with an error, so it is the plain sentence, never a status code. */
export const searchFailedText = (): string => errorCopy.failed('search').text;

/** The line a search shows in place of its results, and whether it is a failure: a held search is calm, an error is not. */
export function searchNote(
  error: string | null,
  linkDown: boolean,
  pending: boolean,
): { text: string; failed: boolean } | null {
  if (error !== null) return { text: error, failed: true };
  return linkDown && pending ? { text: SEARCH_WAITS, failed: false } : null;
}

export const SEARCH_FILTERS: readonly { filter: ChatSearchFilter; label: string }[] = [
  { filter: 'active', label: 'Active' },
  { filter: 'snoozed', label: 'Snoozed' },
  { filter: 'archived', label: 'Archived' },
  { filter: 'hidden', label: 'Hidden' },
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now", "5m", "9h", "16d", "2y" — the narrowest form of how long ago. */
export function shortAge(ms: number, now: number = Date.now()): string {
  const delta = now - ms;
  if (delta < MINUTE) return 'now';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h`;
  if (delta < 365 * DAY) return `${Math.floor(delta / DAY)}d`;
  return `${Math.floor(delta / (365 * DAY))}y`;
}

/** The hit's folder, its group when that is not Active, and its match count when more than one. */
export function hitMeta(hit: Pick<ChatSearchHit, 'folder' | 'section' | 'messageMatches'>): {
  folder: string;
  group: string | null;
  matches: string | null;
} {
  const filter = searchFilterOf(hit.section);
  const group = SEARCH_FILTERS.find((f) => f.filter === filter && f.filter !== 'active');
  return {
    folder: hit.folder.split('/').filter(Boolean).pop() ?? hit.folder,
    group: group?.label ?? null,
    matches: hit.messageMatches > 1 ? `${hit.messageMatches} matches` : null,
  };
}

/** The message a hit opens the chat at, if the match was in one. */
export function searchHitSeq(hit: Pick<ChatSearchHit, 'snippet'>): number | undefined {
  return hit.snippet?.seq ?? undefined;
}
