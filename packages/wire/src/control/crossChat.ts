import { z } from 'zod';
import { route } from './route.js';

const IdParams = z.object({ id: z.string().min(1) }).strict();

export const SendToBody = z
  .object({
    chatId: z.string().min(1),
    message: z.string().min(1),
    voicePrefix: z.string().optional(),
    goal: z.string().min(1).optional(),
    confirmArchived: z.boolean().optional(),
    // Always baked in by the MCP child from its own PATCH_CHAT_ID, never an agent-supplied
    // argument: a request without one bypassed the wrapper, and is refused rather than
    // defaulted to an untraceable reveal.
    callerChatId: z.string().min(1),
    localId: z.string().min(1).max(128).optional(),
  })
  .strict();

// The MCP child bakes both ids: `patch_send_back` always self-targets the calling branch.
const SendBackBody = z
  .object({
    chatId: z.string().min(1),
    branchId: z.string().min(1),
  })
  .strict();

const ListChatsQuery = z
  .object({
    scope: z.enum(['archived', 'all', 'open']).optional(),
    /** For scope 'open': where the page starts and how many chats it holds. */
    offset: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    hidden: z.enum(['true', 'false']).optional(),
    jobs: z.enum(['true', 'false']).optional(),
    /** The calling chat, when there is one (the CLI in a terminal has none). */
    callerChatId: z.string().min(1).optional(),
  })
  .strict();

const HostLogQuery = z
  .object({
    host: z.string().min(1).optional(),
    chatId: z.string().min(1).optional(),
    lines: z.coerce.number().int().positive().max(2000).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

const SearchChatsQuery = z
  .object({
    query: z.string().min(1),
    limit: z.coerce.number().int().positive().max(100).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// since/until are required: the window is always explicit. The server clamps the
// span and page size; this schema only validates shape.
const ActivityQuery = z
  .object({
    since: z.coerce.number().int().nonnegative(),
    until: z.coerce.number().int().nonnegative(),
    messagesCursor: z.coerce.number().int().nonnegative().optional(),
    /** Also return chat dwell sessions; a `sessionsCursor` implies it. */
    includeSessions: z
      .enum(['true', 'false', '1', '0'])
      .transform((v) => v === 'true' || v === '1')
      .optional(),
    sessionsCursor: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// A limit above the cap is clamped, not refused: asking for 5000 gets the first 200.
const HistoryQuery = z
  .object({
    fromSeq: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    callerChatId: z.string().min(1).optional(),
  })
  .strict();

const ok = z.object({ ok: z.boolean() });

export const sendTo = route({
  method: 'POST',
  path: '/internal/send-to',
  body: SendToBody,
  result: z.object({
    ok: z.boolean(),
    queued: z.boolean(),
    duplicate: z.boolean().optional(),
    targetChatName: z.string().optional(),
    targetWasArchived: z.boolean().optional(),
    note: z.string().optional(),
  }),
});

export const sendBack = route({
  method: 'POST',
  path: '/internal/send-back',
  body: SendBackBody,
  result: ok,
});

export const stop = route({
  method: 'POST',
  path: '/internal/stop/:id',
  params: IdParams,
  result: ok,
});

export const SnoozeBody = z
  .object({
    /** An ISO 8601 date-time with its offset, or null to unsnooze. */
    until: z.string().datetime({ offset: true }).nullable(),
    callerChatId: z.string().min(1),
  })
  .strict();

export const snooze = route({
  method: 'POST',
  path: '/internal/snooze/:id',
  params: IdParams,
  body: SnoozeBody,
  result: ok,
});

export const peek = route({
  method: 'GET',
  path: '/internal/peek/:id',
  params: z.object({ id: z.string() }),
  query: z.object({ limit: z.string().optional(), callerChatId: z.string().optional() }),
  result: z.object({
    chat_state: z.unknown(),
    events: z.array(z.unknown()),
    truncated: z.boolean(),
    pending: z.array(z.unknown()),
  }),
});

export const history = route({
  method: 'GET',
  path: '/internal/history/:id',
  params: IdParams,
  query: HistoryQuery,
  result: z.object({
    events: z.array(z.unknown()),
    pending: z.array(z.unknown()),
    nextFromSeq: z.number().optional(),
  }),
});

export const listChats = route({
  method: 'GET',
  path: '/internal/chats',
  query: ListChatsQuery,
  result: z.object({
    chats: z.array(z.unknown()),
    total: z.number().optional(),
    offset: z.number().optional(),
    nextOffset: z.number().optional(),
  }),
});

export const searchChats = route({
  method: 'GET',
  path: '/internal/search-chats',
  query: SearchChatsQuery,
  result: z.object({
    results: z.array(z.unknown()),
    truncated: z.boolean(),
    chatsWithoutLog: z.number(),
  }),
});

export const activity = route({
  method: 'GET',
  path: '/internal/activity',
  query: ActivityQuery,
  result: z.object({
    messages: z.array(z.unknown()),
    messagesTruncated: z.boolean(),
    nextMessagesCursor: z.number().optional(),
    chatSessions: z.array(z.unknown()).optional(),
    sessionsTruncated: z.boolean().optional(),
    nextSessionsCursor: z.number().optional(),
  }),
});

export const hostLog = route({
  method: 'GET',
  path: '/internal/host-log',
  query: HostLogQuery,
  result: z.object({ hostId: z.string(), path: z.string(), lines: z.array(z.string()) }),
});
