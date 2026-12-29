import type { FastifyInstance } from 'fastify';
import { chatLink, withSpokenTimes } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import { OPEN_CHATS_PAGE, filterOpen, pageOpenChats } from '../audio/chatLookup.js';
import type { CrossChatDeps } from './crossChat.js';
import { activity, history, hostLog, listChats, peek, searchChats } from '@patch/wire/control';
import { callerChat, callerId } from './caller.js';
import { Refusal, parse, refuse, relayFailure } from './errors.js';
import { serverDecides, type RouteKit } from './kit.js';

const PEEK_LIMIT = 50;
const PAGE_CAP = 200;

/** Each moment of a cross-chat tool's answer also told in the account's zone. */
const spoken = <T>(payload: T): T => withSpokenTimes(payload, Date.now(), accountTimeZone());

/** A chat as an agent is told of it, with the link that opens it from a message. */
const linked = <T extends { chatId: string }>(chat: T): T & { link: string } => ({
  ...chat,
  link: chatLink(chat.chatId),
});

/** A call the server answers; its failure is `fail`'s refusal. */
async function asked<T>(call: () => Promise<T>, fail: (err: unknown) => Refusal): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw fail(err);
  }
}

const unavailable = (code: string) => (err: unknown) =>
  err instanceof Refusal ? err : refuse(502, code, err);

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
  | 'daemon'
  | 'peekFromServer'
  | 'historyFromServer'
  | 'listAccountChats'
  | 'searchAccountChats'
  | 'getActivity'
  | 'getHostLog'
>;

/**
 * The tools that read the account's chats. The server answers all of them from its own
 * record and chat status, for a chat on any host, and none falls back to this host's own
 * view: a partial answer would read as the truth.
 */
export function registerCrossChatReads(app: FastifyInstance, kit: RouteKit, deps: ReadDeps): void {
  // A goal's judge reads its working chat with these same tools, within one check's allowance.
  const charged = <T extends object>(caller: string, answer: T, readChatId?: string): T => {
    const spent = deps.daemon.goals.reads.charge(caller, answer, readChatId);
    if (spent !== null) throw refuse(429, 'read_allowance_used', spent);
    return answer;
  };

  // patch_peek: the chat's entry and status, the latest slice of its record, and whether older entries exist.
  kit.route(
    app,
    peek,
    serverDecides(async ({ params, query, req, attempt }) => {
      const limit = peekLimit(query.limit);
      return charged(
        callerId(req),
        spoken(
          await asked(
            () =>
              attempt((asking) =>
                deps.peekFromServer(
                  { sourceChatId: callerId(req), targetChatId: params.id, limit },
                  asking,
                ),
              ),
            relayFailure,
          ),
        ),
        params.id,
      );
    }),
  );

  // patch_history: a page of the chat's record.
  kit.route(
    app,
    history,
    serverDecides(async ({ params, query, req, attempt }) => {
      const { id } = parse(history.params, params);
      const q = parse(history.query, query);
      return charged(
        callerId(req),
        spoken(
          await asked(
            () =>
              attempt((asking) =>
                deps.historyFromServer(
                  {
                    sourceChatId: callerId(req),
                    targetChatId: id,
                    ...(q.fromSeq !== undefined ? { fromSeq: q.fromSeq } : {}),
                    ...(q.limit !== undefined ? { limit: Math.min(PAGE_CAP, q.limit) } : {}),
                  },
                  asking,
                ),
              ),
            relayFailure,
          ),
        ),
        id,
      );
    }),
  );

  // patch_list_chats: every host's chats, each carrying the server's status.
  kit.route(
    app,
    listChats,
    serverDecides(async ({ query, req, attempt }) => {
      const q = parse(listChats.query, query);
      const listed = await asked(
        () =>
          q.unasked
            ? deps.listAccountChats(callerId(req), q.scope)
            : attempt((asking) => deps.listAccountChats(callerId(req), q.scope, asking)),
        unavailable('server_unreachable'),
      );
      const chats = listed.map(linked);
      if (q.scope !== 'open') return spoken({ chats });
      const wanted = (v: 'true' | 'false' | undefined): boolean | undefined =>
        v === undefined ? undefined : v === 'true';
      const narrowed = filterOpen(chats, { hidden: wanted(q.hidden), jobs: wanted(q.jobs) });
      return spoken(pageOpenChats(narrowed, q.offset ?? 0, q.limit ?? OPEN_CHATS_PAGE));
    }),
  );

  // patch_search_chats: the whole account, from the server's chat index.
  kit.route(
    app,
    searchChats,
    serverDecides(async ({ query, req, attempt }) => {
      const q = parse(searchChats.query, query);
      const callerChatId = callerChat(req);
      const answer = await asked(
        () => attempt((asking) => deps.searchAccountChats(callerChatId, q.query, q.limit, asking)),
        unavailable('search_unavailable'),
      );
      // The agent reads a found chat by chatId, and peek/history route to its owner themselves;
      // naming the machine would only invite it to reason about hosts.
      return charged(
        callerChatId,
        spoken({
          ...answer,
          results: (answer.results as Array<{ chatId: string } & Record<string, unknown>>).map(
            ({ hostId: _hostId, ...rest }) => linked(rest),
          ),
        }),
      );
    }),
  );

  // patch_host_log: a host's daemon log, found by host or by the chat on it, read by the server.
  kit.route(
    app,
    hostLog,
    serverDecides(async ({ query, req, attempt }) => {
      const q = parse(hostLog.query, query);
      const callerChatId = callerChat(req);
      if ((q.host === undefined) === (q.chatId === undefined)) {
        throw refuse(
          400,
          'invalid_input',
          'name either a host or a chatId, not both and not neither',
        );
      }
      const target = q.host !== undefined ? { host: q.host } : { chatId: q.chatId! };
      return await asked(
        () => attempt((asking) => deps.getHostLog(callerChatId, target, q.lines, asking)),
        unavailable('host_log_unavailable'),
      );
    }),
  );

  // patch_activity: the user's own messages, gathered server-side from every host's chat logs.
  kit.route(
    app,
    activity,
    serverDecides(async ({ query, req, attempt }) => {
      const window = parse(activity.query, query);
      const callerChatId = callerChat(req);
      return spoken(
        await asked(
          () => attempt((asking) => deps.getActivity(callerChatId, window, asking)),
          unavailable('activity_unavailable'),
        ),
      );
    }),
  );
}
