// The reads behind search, run on a reader thread. Every statement is bounded by a key or a LIMIT: the message
// matches are those of the newest MESSAGE_CAP messages, the name candidates at most NAME_CAP, and a query too
// short for trigrams looks at the SHORT_SCAN_CHATS newest chats. A page says `capped` when a bound was reached.

import { defineOps, defineStatements } from './registry.js';
import { indexedText } from './search-text.js';
import type { Tx } from './tx.js';

export const MESSAGE_CAP = 5000;
export const NAME_CAP = 5000;
export const SHORT_SCAN_CHATS = 2000;
/** Trigrams cannot match a fragment shorter than this. */
export const MIN_INDEXED_TERM = 3;

const CHAT_COLUMNS = `chat_id AS chatId, json_extract(row_json, '$.name') AS name, last_updated AS lastUpdated`;
const IN_SCOPE = `(:chatIds IS NULL OR c.chat_id IN (SELECT value FROM json_each(:chatIds)))`;

const S = defineStatements('search', {
  nameCandidates: `SELECT c.chat_id AS chatId, json_extract(c.row_json, '$.name') AS name, c.last_updated AS lastUpdated
    FROM chats_fts f JOIN chats c ON c.rowid = f.rowid
    WHERE chats_fts MATCH :query AND ${IN_SCOPE} LIMIT :limit`,
  newestChats: `SELECT ${CHAT_COLUMNS} FROM chats
    WHERE rowid > (SELECT max(rowid) FROM chats) - :limit ORDER BY rowid DESC LIMIT :limit`,
  chatsByIds: `SELECT ${CHAT_COLUMNS} FROM chats
    WHERE chat_id IN (SELECT value FROM json_each(:chatIds)) LIMIT :limit`,
  messageMatches: `SELECT k.chat_id AS chatId, k.seq AS seq FROM msg_fts f JOIN msg_key k ON k.rowid = f.rowid
    WHERE msg_fts MATCH :query
      AND (:chatIds IS NULL OR k.chat_id IN (SELECT value FROM json_each(:chatIds)))
    ORDER BY f.rowid DESC LIMIT :limit`,
  message: `SELECT k.role AS role, k.ts AS createdAt, e.body AS body FROM msg_key k
    JOIN events e ON e.chat_id = k.chat_id AND e.seq = k.seq
    WHERE k.chat_id = :chatId AND k.seq = :seq`,
});

export interface SearchKey {
  nameMatch: boolean;
  lastUpdated: number;
  chatId: string;
}

export interface SearchParams {
  /** Lowercased words and phrases, all of which must appear. */
  terms: string[];
  /** The whole query when it looks like a chat id: pasting an id finds the chat. */
  id: string | null;
  chatIds: string[] | null;
  limit: number;
  after: SearchKey | null;
}

export interface RawHit extends SearchKey {
  messageMatches: number;
  message: { seq: number; role: string; createdAt: number | null; text: string } | null;
}

export interface RawPage {
  hits: RawHit[];
  more: boolean;
  capped: boolean;
}

interface ChatRow {
  chatId: string;
  name: string | null;
  lastUpdated: number;
}

/** Name before message matches, then newest first, then chat id: the order pages are cut in. */
export function compareKeys(a: SearchKey, b: SearchKey): number {
  if (a.nameMatch !== b.nameMatch) return a.nameMatch ? -1 : 1;
  if (a.lastUpdated !== b.lastUpdated) return b.lastUpdated - a.lastUpdated;
  return a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0;
}

const quoted = (term: string): string => `"${term.replaceAll('"', '""')}"`;
const flat = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ');

function namesMatch(row: ChatRow, p: SearchParams): boolean {
  const named =
    row.name !== null && p.terms.length > 0 && p.terms.every((t) => flat(row.name!).includes(t));
  return named || (p.id !== null && row.chatId.toLowerCase().includes(p.id));
}

function nameQuery(p: SearchParams): string | null {
  const long = p.terms.filter((t) => t.length >= MIN_INDEXED_TERM);
  if (long.length === 0) return null;
  const byName = `name : (${long.map(quoted).join(' AND ')})`;
  return p.id !== null && p.id.length >= MIN_INDEXED_TERM
    ? `${byName} OR chat_id : ${quoted(p.id)}`
    : byName;
}

function chatRows(
  tx: Tx,
  p: SearchParams,
  scope: string | null,
): { rows: ChatRow[]; capped: boolean } {
  const query = nameQuery(p);
  if (query !== null) {
    const rows = tx.all(S.nameCandidates, {
      query,
      chatIds: scope,
      limit: NAME_CAP,
    }) as unknown as ChatRow[];
    return { rows, capped: rows.length === NAME_CAP };
  }
  if (scope !== null) {
    return {
      rows: tx.all(S.chatsByIds, {
        chatIds: scope,
        limit: p.chatIds!.length,
      }) as unknown as ChatRow[],
      capped: false,
    };
  }
  const rows = tx.all(S.newestChats, { limit: SHORT_SCAN_CHATS }) as unknown as ChatRow[];
  return { rows, capped: rows.length === SHORT_SCAN_CHATS };
}

function messageText(body: unknown): string {
  const { content } = JSON.parse(String(body)) as { content: string };
  return indexedText(content);
}

function search(tx: Tx, p: SearchParams): RawPage {
  const scope = p.chatIds === null ? null : JSON.stringify(p.chatIds);
  const hits = new Map<string, RawHit & { newestSeq: number | null }>();
  const add = (row: ChatRow, nameMatch: boolean) =>
    hits.set(row.chatId, {
      chatId: row.chatId,
      lastUpdated: row.lastUpdated,
      nameMatch,
      messageMatches: 0,
      message: null,
      newestSeq: null,
    });
  const names = p.terms.length === 0 ? { rows: [], capped: false } : chatRows(tx, p, scope);
  for (const row of names.rows) if (namesMatch(row, p)) add(row, true);

  let capped = names.capped;
  if (p.terms.length > 0 && p.terms.every((t) => t.length >= MIN_INDEXED_TERM)) {
    const matches = tx.all(S.messageMatches, {
      query: p.terms.map(quoted).join(' AND '),
      chatIds: scope,
      limit: MESSAGE_CAP,
    }) as unknown as Array<{ chatId: string; seq: number }>;
    capped ||= matches.length === MESSAGE_CAP;
    const perChat = new Map<string, { count: number; newestSeq: number }>();
    for (const { chatId, seq } of matches) {
      const seen = perChat.get(chatId);
      perChat.set(chatId, {
        count: (seen?.count ?? 0) + 1,
        newestSeq: Math.max(seen?.newestSeq ?? seq, seq),
      });
    }
    const unknown = [...perChat.keys()].filter((id) => !hits.has(id));
    if (unknown.length > 0) {
      const rows = tx.all(S.chatsByIds, {
        chatIds: JSON.stringify(unknown),
        limit: unknown.length,
      }) as unknown as ChatRow[];
      for (const row of rows) add(row, false);
    }
    for (const [chatId, m] of perChat) {
      const hit = hits.get(chatId);
      if (hit) Object.assign(hit, { messageMatches: m.count, newestSeq: m.newestSeq });
    }
  }

  const ranked = [...hits.values()]
    .filter((h) => p.after === null || compareKeys(h, p.after) > 0)
    .sort(compareKeys);
  const page = ranked.slice(0, p.limit).map(({ newestSeq, ...hit }) => {
    const row =
      newestSeq === null
        ? undefined
        : (tx.get(S.message, { chatId: hit.chatId, seq: newestSeq }) as
            | { role: string; createdAt: number | null; body: string }
            | undefined);
    return row
      ? {
          ...hit,
          message: {
            seq: newestSeq!,
            role: row.role,
            createdAt: row.createdAt,
            text: messageText(row.body),
          },
        }
      : hit;
  });
  return { hits: page, more: ranked.length > p.limit, capped };
}

export const searchOps = defineOps('search', { search: (tx, p: SearchParams) => search(tx, p) });
