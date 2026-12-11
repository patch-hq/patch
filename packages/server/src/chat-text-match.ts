// Matching a query's `text` against one chat (spec/03 § Chat search). The one
// place that says which of a chat's fields a search reads: its name, folder,
// status summary, first-message preview, id, and what was said in its record.
// Structured filters narrow the candidates first (`chat-query.ts`); only the
// chats left are read here.
import { folderName, parseSearchQuery } from '@patch/wire';
import type { ChatSummary } from './chat-registry.js';
import type { ChatLogStore } from './chat-log-store.js';
import { matchForm, type RecordMatch } from './record-search.js';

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

export interface TextMatch {
  name: boolean;
  folder: boolean;
  summary: boolean;
  /** The first-message preview matched where the record holds no match. */
  preview: boolean;
  id: boolean;
  /** The newest message in the record that holds every term. */
  record: RecordMatch | null;
  /** Any of the above. */
  any: boolean;
}

const hasAll = (field: string | null, terms: string[]): boolean => {
  if (field === null || terms.length === 0) return false;
  const form = matchForm(field);
  return terms.every((t) => form.includes(t));
};

/** `fullText: false` reads the index alone and leaves the record unread. */
export function matchChatText(
  chat: ChatSummary,
  text: SearchText,
  store: Pick<ChatLogStore, 'searchMessages'>,
  fullText = true,
): TextMatch {
  const { terms } = text;
  const record = fullText ? store.searchMessages(chat.chatId, terms) : null;
  const m = {
    name: hasAll(chat.name, terms),
    folder: hasAll(chat.folder, terms),
    summary: hasAll(chat.statusSummary, terms),
    preview: fullText && record === null && hasAll(chat.preview, terms),
    id: text.id !== null && chat.chatId.toLowerCase().includes(text.id),
    record,
  };
  return { ...m, any: m.name || m.folder || m.summary || m.preview || m.id || record !== null };
}

/** How well a match ranks: a title match outranks a summary, a folder, then a body match. */
export function relevanceOf(chat: ChatSummary, m: TextMatch, text: SearchText): number {
  const projectNamed = hasAll(folderName(chat.folder), text.terms);
  return (m.name ? 4 : 0) + (m.summary ? 2 : 0) + (m.folder ? 1 : 0) + (projectNamed ? 3 : 0);
}
