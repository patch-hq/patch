// Which chats a query's text matches (spec/03 § Chat search): a chat's name, a
// pasted chat id, or a message said in it. Structured filters narrow the
// candidates first (`chat-query.ts`).
import { parseSearchQuery } from '@patch/wire';
import type { ChatSummary } from './chat-registry.js';
import type { ChatMessageMatches, ChatSearchIndex } from './chat-search-index.js';

export interface TextMatch {
  /** The name or the chat id matched. */
  name: boolean;
  messages: ChatMessageMatches | null;
}

export interface SearchText {
  /** Lowercased words and quoted phrases, all of which must appear. */
  terms: string[];
  /** The whole text when it looks like a chat id: pasting an id finds the chat. */
  id: string | null;
}

export function parseText(text: string): SearchText {
  const lowered = text.trim().toLowerCase();
  return { terms: parseSearchQuery(text), id: /^[a-z0-9_-]+$/.test(lowered) ? lowered : null };
}

const flat = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ');

/** The chats among `chats` that match `text`, with how. */
export function matchText(
  chats: readonly ChatSummary[],
  text: SearchText,
  index: Pick<ChatSearchIndex, 'matches'>,
): Map<string, TextMatch> {
  const messages = index.matches(text.terms);
  const found = new Map<string, TextMatch>();
  for (const chat of chats) {
    const name =
      chat.name !== null &&
      text.terms.length > 0 &&
      text.terms.every((t) => flat(chat.name!).includes(t));
    const id = text.id !== null && chat.chatId.toLowerCase().includes(text.id);
    const held = messages.get(chat.chatId) ?? null;
    if (name || id || held !== null) found.set(chat.chatId, { name: name || id, messages: held });
  }
  return found;
}
