// A chat the search found, as a surface shows it (spec/03 § Chat search): the roster's row for the chat, how
// the search matched it, and the section it is drawn under.
import {
  highlightRanges,
  SPECIAL_THREAD_IDS,
  type ChatSearchHit,
  type ChatSearchSection,
} from '@patch/wire';
import type { ChatSummary } from './chat-summary.js';
import type { Roster } from './roster.js';
import type { SearchHit } from './search.js';

/** The section a hit is drawn under: the Manager, else the first of these a chat is in. */
function sectionOf(chat: ChatSummary, roster: Pick<Roster, 'isSnoozed'>): ChatSearchSection {
  if (chat.chatId === SPECIAL_THREAD_IDS.manager) return 'manager';
  if (chat.status === 'archived') return 'archived';
  if (chat.hidden && chat.status === 'active') return 'hidden';
  if (roster.isSnoozed(chat)) return 'snoozed';
  return chat.pinned ? 'pinned' : 'folders';
}

export function toSearchHit(
  chat: ChatSummary,
  hit: SearchHit,
  terms: string[],
  roster: Pick<Roster, 'isSnoozed'>,
): ChatSearchHit {
  return {
    chatId: chat.chatId,
    hostId: chat.hostId,
    name: chat.name,
    preview: chat.preview,
    folder: chat.folder,
    status: chat.status,
    section: sectionOf(chat, roster),
    pinned: chat.pinned,
    snoozedUntil: chat.snoozedUntil,
    ...(chat.snoozeShown === true ? { snoozeShown: true } : {}),
    lastUpdated: chat.lastUpdated,
    jobId: chat.jobId,
    nameMatch: hit.nameMatch,
    nameHighlights: hit.nameMatch && chat.name !== null ? highlightRanges(chat.name, terms) : [],
    messageMatches: hit.messageMatches,
    snippet: hit.snippet && { ...hit.snippet, role: hit.snippet.role as 'user' | 'assistant' },
  };
}
