// The position cursor of `POST /api/chats/query` (spec/04 § Chat query paging).
// It carries the sort key of the last row a page returned and the query it
// belongs to, so the next page is "every row after this key" — stable while
// rows move, appear or disappear in between, and never replayed on another query.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalQuery, type ChatQuery } from '@patch/wire';
import type { SortKey } from './chat-query.js';

const CursorSchema = z.object({
  v: z.literal(2),
  queryHash: z.string().min(1),
  sortKey: z.array(z.union([z.number(), z.string(), z.null()])).min(1),
});

export const hashOfQuery = (query: ChatQuery): string =>
  createHash('sha256').update(canonicalQuery(query)).digest('base64url').slice(0, 22);

export function encodeCursor(query: ChatQuery, sortKey: SortKey): string {
  const body = { v: 2, queryHash: hashOfQuery(query), sortKey };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

/** The key the cursor holds, or why the cursor cannot be used for `query`. */
export function decodeCursor(
  raw: string,
  query: ChatQuery,
  keyLength: number,
): { key: SortKey } | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return { error: 'cursor is not a valid chat query cursor' };
  }
  const parsed = CursorSchema.safeParse(json);
  if (!parsed.success || parsed.data.sortKey.length !== keyLength) {
    return { error: 'cursor is not a valid chat query cursor' };
  }
  if (parsed.data.queryHash !== hashOfQuery(query)) {
    return { error: 'cursor belongs to a different query' };
  }
  return { key: parsed.data.sortKey };
}
