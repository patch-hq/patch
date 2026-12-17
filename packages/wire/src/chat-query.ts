// The chat query (spec/04 § Chat query): one description of "which chats, in
// what order" that the server answers for every surface. A section list, a
// search, a project's chats, and the set a bulk action acts on are all a
// `ChatQuery`; no surface keeps its own idea of what a section holds.
import { z } from 'zod';

/**
 * The lifecycle sections. A chat sits in exactly one of `active`, `hidden`,
 * `snoozed`, `archived` and `deleted`, tested in that order of precedence by
 * the server; `pinned` is the pinned part of `active`, `automations` is every
 * job-spawned chat whatever else it is, and `all` is every chat that is not
 * deleted. Reserved special threads (the Manager) are in `active` and `all` only.
 */
export const CHAT_SECTIONS = [
  'active',
  'pinned',
  'hidden',
  'archived',
  'snoozed',
  'deleted',
  'automations',
  'all',
] as const;
export const ChatSection = z.enum(CHAT_SECTIONS);
export type ChatSection = z.infer<typeof ChatSection>;

/** A closed range of ms-epoch times; either end may be left open. */
export const TimeRange = z
  .object({ from: z.number().int().optional(), to: z.number().int().optional() })
  .strict()
  .refine((r) => r.from === undefined || r.to === undefined || r.from <= r.to, {
    message: 'from must not be after to',
  });
export type TimeRange = z.infer<typeof TimeRange>;

export const CountRange = z
  .object({
    min: z.number().int().nonnegative().optional(),
    max: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max, {
    message: 'min must not be above max',
  });
export type CountRange = z.infer<typeof CountRange>;

/** Every filter narrows the section; all of them given must hold. */
export const ChatQueryFilters = z
  .object({
    /** Exact folder paths. A reserved special thread is in no folder, whichever it sits in. */
    folders: z.array(z.string().min(1)).min(1).optional(),
    hostIds: z.array(z.string().min(1)).min(1).optional(),
    pinned: z.boolean().optional(),
    /** The chat's status state (`idle`, `running`, `failed`, ...), as the server derives it. */
    statuses: z.array(z.string().min(1)).min(1).optional(),
    /** `any`: spawned by a job; `none`: not; or spawned by one of these jobs. */
    automation: z
      .union([
        z.literal('any'),
        z.literal('none'),
        z.object({ jobIds: z.array(z.string().min(1)).min(1) }).strict(),
      ])
      .optional(),
    /** User and assistant messages in the server's record. A chat with no record never matches. */
    messages: CountRange.optional(),
    archivedAt: TimeRange.optional(),
    deletedAt: TimeRange.optional(),
    lastUserActivity: TimeRange.optional(),
    createdAt: TimeRange.optional(),
  })
  .strict();
export type ChatQueryFilters = z.infer<typeof ChatQueryFilters>;

export const CHAT_SORT_KEYS = [
  'archivedAt',
  'deletedAt',
  'snoozedUntil',
  'lastActivity',
  'created',
  'name',
  'messages',
  'project',
  'updated',
  'relevance',
] as const;
export const ChatSortKey = z.enum(CHAT_SORT_KEYS);
export type ChatSortKey = z.infer<typeof ChatSortKey>;

/**
 * `dir` is `desc` unless given. A chat with no value for the key (never
 * archived, no message record) comes last in either direction. `pinnedFirst`
 * puts pinned chats ahead of the rest, most recently pinned first.
 */
export const ChatSort = z
  .object({
    by: ChatSortKey,
    dir: z.enum(['asc', 'desc']).optional(),
    pinnedFirst: z.boolean().optional(),
  })
  .strict();
export type ChatSort = z.infer<typeof ChatSort>;

export const ChatQuery = z
  .object({
    /** One section, or an array for the union of several. */
    section: z.union([ChatSection, z.array(ChatSection).min(1)]),
    /** Words that must all appear in the chat's name, folder, summary, first message or transcript. */
    text: z.string().trim().min(1).optional(),
    filters: ChatQueryFilters.optional(),
    /**
     * Absent: `relevance` when there is `text`, otherwise pinned chats first and
     * then most recently updated. An explicit sort always wins.
     */
    sort: ChatSort.optional(),
  })
  .strict()
  .refine((q) => q.sort?.by !== 'relevance' || q.text !== undefined, {
    message: 'sorting by relevance needs text',
    path: ['sort'],
  });
export type ChatQuery = z.infer<typeof ChatQuery>;

export const CHAT_QUERY_MAX_LIMIT = 200;

/** `POST /api/chats/query`. `limit: 0` asks for the total alone. */
export const ChatQueryRequest = z
  .object({
    query: ChatQuery,
    limit: z.number().int().min(0).max(CHAT_QUERY_MAX_LIMIT),
    /** The `nextCursor` of the page before. Valid only with the same `query`. */
    cursor: z.string().min(1).optional(),
  })
  .strict();
export type ChatQueryRequest = z.infer<typeof ChatQueryRequest>;

/** One page. `chats` are the server's chat rows (`GET /api/chats/:id`). `total` counts the whole query, not the page. */
export interface ChatQueryResponse<Row = unknown> {
  chats: Row[];
  total: number;
  /** The query matches more than `total`: show it as "10,000+". Absent from servers that count exactly. */
  totalCapped?: boolean;
  /** `null` on the last page. */
  nextCursor: string | null;
}

export const BULK_ACTIONS = ['archive', 'unarchive', 'delete', 'restore', 'hide', 'show'] as const;
export const BulkAction = z.enum(BULK_ACTIONS);
export type BulkAction = z.infer<typeof BulkAction>;

/**
 * What a bulk action acts on: chats by id, or every chat a query matches except
 * those the user deselected. `expectedTotal` is the count the user was shown;
 * the server refuses when the query now matches a different number.
 */
export const BulkTarget = z.union([
  z.object({ ids: z.array(z.string().min(1)).min(1).max(1000) }).strict(),
  z
    .object({
      query: ChatQuery,
      except: z.array(z.string().min(1)).optional(),
      expectedTotal: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type BulkTarget = z.infer<typeof BulkTarget>;

/** `POST /api/chats/bulk`. */
export const BulkRequest = z.object({ action: BulkAction, target: BulkTarget }).strict();
export type BulkRequest = z.infer<typeof BulkRequest>;

export const BULK_SKIP_REASONS = [
  'unknown_chat',
  'reserved_special_thread',
  'not_applicable',
] as const;
export type BulkSkipReason = (typeof BULK_SKIP_REASONS)[number];

/** 200: `done` chats were acted on and the rest `skipped`, each with why. */
export interface BulkResponse {
  done: number;
  skipped: Array<{ chatId: string; reason: BulkSkipReason }>;
}

/** 409: the query now matches `total` chats, not the `expectedTotal` the user saw. */
export interface BulkTotalMismatch {
  error: 'total_changed';
  total: number;
}

/**
 * `POST /api/chats/read` and `POST /api/chats/unread` (spec/05 § Chat status):
 * set the account's read mark on the chats named by id or matched by a query.
 * The server takes the mark from its own newest agent message, never from the
 * caller. Answers `BulkResponse`, or 409 `BulkTotalMismatch` for a query target.
 */
export const ReadMarkRequest = z.object({ target: BulkTarget }).strict();
export type ReadMarkRequest = z.infer<typeof ReadMarkRequest>;

/** Canonical form of a query: the same description always yields the same string. */
export function canonicalQuery(q: ChatQuery): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v !== null && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .filter(([, x]) => x !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, x]) => [k, sorted(x)]),
          )
        : v;
  return JSON.stringify(sorted(q));
}
