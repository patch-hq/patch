// Ranked search hits over every chat (spec/03 § Chat search): the one search the
// REST route and the agent tool share. Matching is `chat-text-match.ts`; this
// turns the matches into hits, ranked, and cuts snippets for the ones shown.
import {
  compareChatSearchHits,
  highlightRanges,
  makeSnippet,
  searchFilterOf,
  SPECIAL_THREAD_IDS,
  type ChatSearchFilter,
  type ChatSearchHit,
  type ChatSearchSection,
} from '@patch/wire';
import type { ChatLogStore } from './chat-log-store.js';
import type { ChatRegistry } from './chat-registry.js';
import type { ChatSummary } from './chat-summary.js';
import { inSection } from './chat-query.js';
import { matchText, parseText } from './chat-text-match.js';

export interface SearchDeps {
  chatRegistry: ChatRegistry;
  chatLogStore: Pick<ChatLogStore, 'search'>;
}

/** The section a hit is drawn under: the Manager, else the first of these a chat is in. */
function sectionOf(chat: ChatSummary, clock: ChatRegistry): ChatSearchSection {
  if (chat.chatId === SPECIAL_THREAD_IDS.manager) return 'manager';
  const own = (['archived', 'hidden', 'snoozed', 'pinned'] as const).find((s) =>
    inSection(chat, s, clock),
  );
  return own ?? 'folders';
}

export interface Search {
  /** Every chat the query matches, best first, without snippets. The Manager is never a hit. */
  hits: ChatSearchHit[];
  counts: Record<ChatSearchFilter, number>;
  /** `page` with the newest matching message of each cut into a snippet. */
  withSnippets(page: readonly ChatSearchHit[]): ChatSearchHit[];
}

export function search(deps: SearchDeps, query: string): Search {
  const text = parseText(query);
  const chats = deps.chatRegistry.list({ section: 'all' });
  const index = deps.chatLogStore.search;
  const found = matchText(chats, text, index);
  const hits: ChatSearchHit[] = [];
  for (const chat of chats) {
    const m = found.get(chat.chatId);
    if (m === undefined) continue;
    const section = sectionOf(chat, deps.chatRegistry);
    if (section === 'manager') continue;
    hits.push({
      chatId: chat.chatId,
      hostId: chat.hostId,
      name: chat.name,
      preview: chat.preview,
      folder: chat.folder,
      status: chat.status,
      section,
      pinned: chat.pinned,
      snoozedUntil: chat.snoozedUntil,
      ...(chat.snoozeShown === true ? { snoozeShown: true } : {}),
      lastUpdated: chat.lastUpdated,
      jobId: chat.jobId,
      nameMatch: m.name,
      nameHighlights: m.name && chat.name !== null ? highlightRanges(chat.name, text.terms) : [],
      messageMatches: m.messages?.count ?? 0,
      snippet: null,
    });
  }
  hits.sort(compareChatSearchHits);
  const counts = { active: 0, snoozed: 0, archived: 0, hidden: 0 };
  for (const h of hits) {
    const filter = searchFilterOf(h.section);
    if (filter !== null) counts[filter] += 1;
  }
  return {
    hits,
    counts,
    withSnippets: (page) =>
      page.map((hit) => {
        const seq = found.get(hit.chatId)?.messages?.newestSeq;
        const message = seq === undefined ? null : index.message(hit.chatId, seq);
        if (message === null) return hit;
        const { text: snippet, highlights } = makeSnippet(message.text, text.terms);
        return {
          ...hit,
          snippet: {
            text: snippet,
            highlights,
            role: message.role,
            seq: message.seq,
            createdAt: message.createdAt,
          },
        };
      }),
  };
}
