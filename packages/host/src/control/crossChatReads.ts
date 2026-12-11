import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withSpokenTimes } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import { OPEN_CHATS_PAGE, filterOpen, pageOpenChats } from '../audio/chatLookup.js';
import type { CrossChatDeps } from './crossChat.js';
import { parse, refuse, relayFailure, type Refusal } from './errors.js';
import type { RouteKit } from './kit.js';

const IdParams = z.object({ id: z.string().min(1) }).strict();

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

const PEEK_LIMIT = 50;
const PAGE_CAP = 200;

/** Each moment of a cross-chat tool's answer also told in the account's zone. */
const spoken = <T>(payload: T): T => withSpokenTimes(payload, Date.now(), accountTimeZone());

/** A call the server answers; its failure is `fail`'s refusal. */
async function asked<T>(call: () => Promise<T>, fail: (err: unknown) => Refusal): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw fail(err);
  }
}

const unavailable = (code: string) => (err: unknown) => refuse(502, code, err);

function peekLimit(raw: string | undefined): number {
  if (raw === undefined) return PEEK_LIMIT;
  // Floored first: 0.5 is "positive" but would ask for zero events.
  const parsed = Math.floor(Number(raw));
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw refuse(400, 'invalid_input', 'limit must be a positive number');
  }
  return Math.min(PAGE_CAP, parsed);
}

type ReadDeps = Pick<
  CrossChatDeps,
  'peekFromServer' | 'historyFromServer' | 'listAccountChats' | 'searchAccountChats' | 'getActivity'
>;

/**
 * The tools that read the account's chats. The server answers all of them from its own
 * record and chat status, for a chat on any host, and none falls back to this host's own
 * view: a partial answer would read as the truth.
 */
export function registerCrossChatReads(app: FastifyInstance, kit: RouteKit, deps: ReadDeps): void {
  const { logged } = kit;

  // patch_peek: the chat's entry and status, the latest slice of its record, and whether older entries exist.
  app.get<{ Params: { id: string }; Querystring: { limit?: string; callerChatId?: string } }>(
    '/internal/peek/:id',
    async (req) => {
      const limit = peekLimit(req.query.limit);
      const { callerChatId } = req.query;
      return logged({ tool: 'patch_peek', callerChatId, targetChatId: req.params.id }, async () =>
        spoken(
          await asked(
            () =>
              deps.peekFromServer({
                sourceChatId: callerChatId ?? 'cli',
                targetChatId: req.params.id,
                limit,
              }),
            relayFailure,
          ),
        ),
      );
    },
  );

  // patch_history: a page of the chat's record.
  app.get<{ Params: { id: string } }>('/internal/history/:id', async (req) => {
    const { id } = parse(IdParams, req.params);
    const q = parse(HistoryQuery, req.query);
    return logged(
      { tool: 'patch_history', callerChatId: q.callerChatId, targetChatId: id },
      async () =>
        spoken(
          await asked(
            () =>
              deps.historyFromServer({
                sourceChatId: q.callerChatId ?? 'cli',
                targetChatId: id,
                ...(q.fromSeq !== undefined ? { fromSeq: q.fromSeq } : {}),
                ...(q.limit !== undefined ? { limit: Math.min(PAGE_CAP, q.limit) } : {}),
              }),
            relayFailure,
          ),
        ),
    );
  });

  // patch_list_chats: every host's chats, each carrying the server's status.
  app.get('/internal/chats', async (req) => {
    const q = parse(ListChatsQuery, req.query);
    return logged({ tool: 'patch_list_chats', callerChatId: q.callerChatId }, async () => {
      const chats = await asked(
        () => deps.listAccountChats(q.callerChatId ?? 'cli', q.scope),
        unavailable('server_unreachable'),
      );
      if (q.scope !== 'open') return spoken({ chats });
      const wanted = (v: 'true' | 'false' | undefined): boolean | undefined =>
        v === undefined ? undefined : v === 'true';
      const narrowed = filterOpen(chats, { hidden: wanted(q.hidden), jobs: wanted(q.jobs) });
      return spoken(pageOpenChats(narrowed, q.offset ?? 0, q.limit ?? OPEN_CHATS_PAGE));
    });
  });

  // patch_search_chats: the whole account, from the server's chat index.
  app.get('/internal/search-chats', async (req) => {
    const q = parse(SearchChatsQuery, req.query);
    return logged({ tool: 'patch_search_chats', callerChatId: q.callerChatId }, async () => {
      const answer = await asked(
        () => deps.searchAccountChats(q.callerChatId, q.query, q.limit),
        unavailable('search_unavailable'),
      );
      // The agent reads a found chat by chatId, and peek/history route to its owner themselves;
      // naming the machine would only invite it to reason about hosts.
      return spoken({
        ...answer,
        results: (answer.results as Array<Record<string, unknown>>).map(
          ({ hostId: _hostId, ...rest }) => rest,
        ),
      });
    });
  });

  // patch_activity: the user's own messages, gathered server-side from every host's chat logs.
  app.get('/internal/activity', async (req) => {
    const q = parse(ActivityQuery, req.query);
    return logged({ tool: 'patch_activity', callerChatId: q.callerChatId }, async () =>
      spoken(
        await asked(
          () =>
            deps.getActivity(
              q.callerChatId,
              q.since,
              q.until,
              q.messagesCursor,
              q.limit,
              q.includeSessions,
              q.sessionsCursor,
            ),
          unavailable('activity_unavailable'),
        ),
      ),
    );
  });
}
