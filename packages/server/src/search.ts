// Search over every chat on the account (spec/03 § Chat search), answered from the database's trigram indexes.
// A hit is a chat whose name or id matches, or that holds a message every term is in. Name matches rank first,
// then the newest chat. Section filters and section counts belong to the roster; `chatIds` narrows the search.

import {
  CHAT_SEARCH_MAX_LIMIT,
  makeSnippet,
  parseSearchQuery,
  type ChatSearchRange,
} from '@patch/wire';
import type { Database } from './db/database.js';
import { searchOps, type RawPage, type SearchKey, type SearchParams } from './db/search-ops.js';

export interface SearchOptions {
  chatIds?: readonly string[];
  limit: number;
  cursor?: string;
}

export interface SearchHit {
  chatId: string;
  lastUpdated: number;
  nameMatch: boolean;
  /** Messages holding every term, among the newest the search looked at. */
  messageMatches: number;
  /** The newest matching message, cut around the first term. */
  snippet: {
    text: string;
    highlights: ChatSearchRange[];
    role: string;
    seq: number;
    createdAt: number | null;
  } | null;
}

export interface SearchPage {
  hits: SearchHit[];
  nextCursor: string | null;
  /** A search bound was reached: older matches may exist that were not counted. */
  capped: boolean;
}

export class InvalidCursor extends Error {}

export { compareKeys } from './db/search-ops.js';

/** The cursor for the page after `hit`. */
export function cursorOf({ nameMatch, lastUpdated, chatId }: SearchKey): string {
  return Buffer.from(JSON.stringify({ nameMatch, lastUpdated, chatId })).toString('base64url');
}

export function keyOfCursor(cursor: string): SearchKey {
  try {
    const key = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as SearchKey;
    if (
      typeof key.nameMatch === 'boolean' &&
      typeof key.lastUpdated === 'number' &&
      typeof key.chatId === 'string'
    )
      return key;
  } catch {
    // reported below
  }
  throw new InvalidCursor('search cursor is not one this search issued');
}

export class Search {
  constructor(private readonly db: Pick<Database, 'read'>) {}

  async search(text: string, opts: SearchOptions): Promise<SearchPage> {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > CHAT_SEARCH_MAX_LIMIT) {
      throw new RangeError(`limit must be an integer 1..${CHAT_SEARCH_MAX_LIMIT}`);
    }
    const lowered = text.trim().toLowerCase();
    const params: SearchParams = {
      terms: parseSearchQuery(text),
      id: /^[a-z0-9_-]+$/.test(lowered) ? lowered : null,
      chatIds: opts.chatIds === undefined ? null : [...opts.chatIds],
      limit: opts.limit,
      after: opts.cursor === undefined ? null : keyOfCursor(opts.cursor),
    };
    const page = JSON.parse(await this.db.read(searchOps.search, params)) as RawPage;
    const hits = page.hits.map(({ message, ...hit }): SearchHit => {
      if (message === null) return { ...hit, snippet: null };
      const { text: snippet, highlights } = makeSnippet(message.text, params.terms);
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
    });
    const last = hits.at(-1);
    return { hits, nextCursor: page.more && last ? cursorOf(last) : null, capped: page.capped };
  }
}
