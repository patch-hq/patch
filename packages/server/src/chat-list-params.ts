// `GET /api/chats`'s query string, as a chat query (spec/01 § GET /api/chats).
// The parameters predate `POST /api/chats/query` and clients built before it
// still send them, so each stays and means the query it always selected:
//
//   archived=only|include   deleted=only   snoozed=only|include   hidden=only
//   automations=only        order=asc|desc limit=1..200  cursor=…  offset=n
//
// A `*=only` selects that section alone (deleted, then automations, hidden,
// snoozed, archived win in that order); `automations=only` is every chat a job
// started, in any section but deleted. `include` adds the section to the
// active list. Anything else is refused. `offset` is for clients that predate
// the cursor.
import type { ChatQuery, ChatSection } from '@patch/wire';
import { CHAT_QUERY_MAX_LIMIT } from '@patch/wire';

export interface ListParams {
  query: ChatQuery;
  limit: number | undefined;
  cursor: string | undefined;
  offset: number | undefined;
}

export type ParsedListParams = ListParams | { error: string; got?: string };

/** The value of a param that may only be one of `allowed`, or an error naming them. */
function choice<T extends string>(
  p: URLSearchParams,
  name: string,
  allowed: readonly T[],
): T | undefined | { error: string } {
  const raw = p.get(name);
  if (raw === null) return undefined;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  const names = allowed.map((a) => `'${a}'`).join(' or ');
  return { error: `${name} must be ${names} (got ${JSON.stringify(raw)})` };
}

const isError = (v: unknown): v is { error: string } =>
  typeof v === 'object' && v !== null && 'error' in v;

export function parseListParams(p: URLSearchParams): ParsedListParams {
  const archived = choice(p, 'archived', ['only', 'include']);
  const deleted = choice(p, 'deleted', ['only']);
  const snoozed = choice(p, 'snoozed', ['only', 'include']);
  const hidden = choice(p, 'hidden', ['only']);
  const automations = choice(p, 'automations', ['only']);
  const order = choice(p, 'order', ['asc', 'desc']);
  for (const v of [archived, deleted, snoozed, hidden, automations, order]) {
    if (isError(v)) return v;
  }

  let limit: number | undefined;
  const limitParam = p.get('limit');
  if (limitParam !== null) {
    const n = Number(limitParam);
    if (!Number.isInteger(n) || n <= 0 || n > CHAT_QUERY_MAX_LIMIT) {
      return { error: 'limit must be an integer 1..200', got: limitParam };
    }
    limit = n;
  }
  const cursor = p.get('cursor') ?? undefined;
  const offsetParam = p.get('offset');
  if (cursor !== undefined && offsetParam !== null) {
    return { error: 'pass cursor or offset, not both' };
  }
  let offset: number | undefined;
  if (offsetParam !== null) {
    const n = Number(offsetParam);
    if (!Number.isInteger(n) || n < 0) {
      return { error: 'offset must be a non-negative integer', got: offsetParam };
    }
    offset = n;
  }

  const only: ChatSection[] = [];
  if (deleted === 'only') only.push('deleted');
  if (automations === 'only') only.push('all');
  if (hidden === 'only') only.push('hidden');
  if (snoozed === 'only') only.push('snoozed');
  if (archived === 'only') only.push('archived');
  const sections: ChatSection[] =
    only.length > 0
      ? [only[0]!]
      : [
          'active',
          ...(snoozed === 'include' ? (['snoozed'] as const) : []),
          ...(archived === 'include' ? (['archived'] as const) : []),
        ];
  const query: ChatQuery = {
    section: sections.length === 1 ? sections[0]! : sections,
    ...(only[0] === 'all' ? { filters: { automation: 'any' } } : {}),
    ...(order === 'asc' ? { sort: { by: 'updated', dir: 'asc', pinnedFirst: true } } : {}),
  };
  return { query, limit, cursor, offset };
}
