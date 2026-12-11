// Chats-tab search (spec/03 § Chat search): the query rule and the words a hit's
// row says. The request itself is useChatSearch.ts; the rows are SearchHitRow.

import { CHAT_SEARCH_MIN_QUERY, searchFilterOf, type ChatSearchHit } from '@patch/wire';

/** The trimmed query, or null when it is too short to send. */
export function searchableQuery(raw: string): string | null {
  const q = raw.trim();
  return q.length >= CHAT_SEARCH_MIN_QUERY ? q : null;
}

function basename(folder: string): string {
  const segs = folder.split('/').filter(Boolean);
  return segs.length > 0 ? segs[segs.length - 1]! : folder;
}

/** The meta line: folder · Section (when not active) · N matches (when more than one). */
export function hitMetaLine(hit: ChatSearchHit): string {
  const filter = searchFilterOf(hit.section);
  const section = filter === null || filter === 'active' ? null : hit.section;
  return [
    basename(hit.folder),
    section === null ? null : section[0]!.toUpperCase() + section.slice(1),
    hit.messageMatches > 1 ? `${hit.messageMatches} matches` : null,
  ]
    .filter((p): p is string => p !== null && p !== '')
    .join(' · ');
}

/**
 * The route a hit opens: the chat, with the matched message's seq so the chat
 * opens scrolled to it. No seq (a name-only match, or a message the host never
 * numbered) opens the chat where it normally opens.
 */
export function searchHitRoute(hit: Pick<ChatSearchHit, 'chatId' | 'snippet'>): {
  pathname: '/chats/[chatId]';
  params: { chatId: string; seq?: string };
} {
  const seq = hit.snippet?.seq;
  return {
    pathname: '/chats/[chatId]',
    params:
      typeof seq === 'number' ? { chatId: hit.chatId, seq: String(seq) } : { chatId: hit.chatId },
  };
}
