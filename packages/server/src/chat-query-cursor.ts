// The cursor of `POST /api/chats/query` (spec/04 § Chat query paging): the roster's or the search's cursor for
// the page after, bound to the query it was issued for so it is never replayed on another.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalQuery, type ChatQuery } from '@patch/wire';

const CursorSchema = z.object({
  v: z.literal(3),
  queryHash: z.string().min(1),
  at: z.string().min(1),
});

const hashOfQuery = (query: ChatQuery): string =>
  createHash('sha256').update(canonicalQuery(query)).digest('base64url').slice(0, 22);

export function encodeCursor(query: ChatQuery, at: string): string {
  const body = { v: 3, queryHash: hashOfQuery(query), at };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

/** The inner cursor, or why this one cannot be used for `query`. */
export function decodeCursor(raw: string, query: ChatQuery): { at: string } | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return { error: 'cursor is not a valid chat query cursor' };
  }
  const parsed = CursorSchema.safeParse(json);
  if (!parsed.success) return { error: 'cursor is not a valid chat query cursor' };
  if (parsed.data.queryHash !== hashOfQuery(query)) {
    return { error: 'cursor belongs to a different query' };
  }
  return { at: parsed.data.at };
}
