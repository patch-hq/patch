// The host's account-wide asks of the Patch server, through `ServerAsks`. Offline or unanswered asks throw.

import { HOST_CALLER_ID, LIST_CHATS_MAX_LIMIT } from '@patch/wire';
import type {
  PatchActivityRequestEvent,
  PatchActivityResponseEvent,
  PatchListChatsResponseEvent,
  PatchSearchChatsResponseEvent,
  ScreenRequest,
  ServerAnswerTo,
  ServerRequest,
  TimerRequest,
} from '@patch/wire';
import { serverTooOld, throwIfSensitive, type Asking } from './permission/asking.js';
import type { ServerAsks } from './server-asks.js';

/** Which messages, and which page of them. */
export type ActivityWindow = Omit<
  PatchActivityRequestEvent,
  'type' | 'sourceChatId' | 'requestId' | 'mayAsk' | keyof Asking
>;

export type AccountChat = PatchListChatsResponseEvent['chats'][number];

const LIST_CHATS_TIMEOUT_MS = 10_000;
const SEARCH_TIMEOUT_MS = 30_000;
// Must outlast the server's own per-host retries (ACTIVITY_READ_ATTEMPTS x timeout).
const ACTIVITY_TIMEOUT_MS = 45_000;
const TIMERS_SCREENS_TIMEOUT_MS = 15_000;
// The server's own wait on the host is 10s per round trip, and a log read makes two.
const HOST_LOG_TIMEOUT_MS = 30_000;

export interface ServerAskDeps {
  asks: ServerAsks;
  /** Thrown when a timers/screens ask is answered with a refusal. */
  refusal: (message: string) => Error;
}

export function createServerAsk(deps: ServerAskDeps) {
  const ask = <Q extends ServerRequest>(opts: {
    build: (requestId: string) => Q;
    offline: string;
    timeoutMs: number;
    timeoutMessage: string;
    legacy?: { sourceChatId: string; answeredWithoutId: () => void };
  }): Promise<ServerAnswerTo<Q>> =>
    deps.asks.ask({
      frame: opts.build,
      timeoutMs: opts.timeoutMs,
      failures: {
        offline: () => new Error(opts.offline),
        lost: () => new Error(opts.offline),
        timeout: () => new Error(opts.timeoutMessage),
      },
      ...(opts.legacy ? { legacy: opts.legacy } : {}),
    });

  /** An ask for a list of the whole account; the person asked about it is the gate's to wait for. */
  const askForList = async <Q extends ServerRequest>(
    opts: { offline: string; timeoutMs: number; timeoutMessage: string },
    sourceChatId: string,
    asking: Asking | undefined,
    build: (common: { sourceChatId: string; requestId: string; mayAsk?: true } & Asking) => Q,
  ): Promise<ServerAnswerTo<Q>> => {
    let withoutId = false;
    const answer = await ask({
      ...opts,
      build: (requestId) =>
        build({ sourceChatId, requestId, ...(asking && { mayAsk: true, ...asking }) }),
      legacy: { sourceChatId, answeredWithoutId: () => void (withoutId = true) },
    });
    // Such a server left out what it would have to ask about, and did not say so.
    if (asking && withoutId && sourceChatId !== HOST_CALLER_ID) throw serverTooOld();
    throwIfSensitive((answer as { sensitive?: Parameters<typeof throwIfSensitive>[0] }).sensitive);
    return answer;
  };

  const timersOrScreens = async (
    what: 'timers' | 'screens',
    build: (requestId: string) => ServerRequest & { type: 'timers.request' | 'screens.request' },
  ): Promise<string> => {
    const answer = await ask({
      build,
      offline: `The ${what} are kept by the server, and the link to it is offline.`,
      timeoutMs: TIMERS_SCREENS_TIMEOUT_MS,
      timeoutMessage: `The server did not answer the ${what} request within 15 seconds.`,
    });
    // A refusal ("no timer matches pasta") is an answer for the voice to say, not a host failure.
    if (!answer.ok) throw deps.refusal(answer.message);
    return answer.message;
  };

  return {
    /** Every chat on the account with the host each lives on. Without `asking`, the chats `sourceChatId` is shown with nobody asked. */
    async accountChats(
      sourceChatId: string,
      scope?: 'archived' | 'all' | 'open',
      asking?: Asking,
    ): Promise<AccountChat[]> {
      // The server answers one page at a time; an unpaged ask stops at LIST_CHATS_DEFAULT_LIMIT, which hid
      // every older chat from `chats get`, prefix and name lookups, and the open-chats total.
      const chats: AccountChat[] = [];
      let cursor: string | undefined;
      do {
        const answer = await askForList(
          {
            offline: 'patch_list_chats: the server link is offline; cannot list chats',
            timeoutMs: LIST_CHATS_TIMEOUT_MS,
            timeoutMessage: `listing chats: the server did not answer within ${LIST_CHATS_TIMEOUT_MS / 1000}s`,
          },
          sourceChatId,
          asking,
          (common) => ({
            type: 'patch.list_chats.request',
            ...common,
            ...(scope !== undefined ? { scope } : {}),
            limit: LIST_CHATS_MAX_LIMIT,
            ...(cursor !== undefined ? { cursor } : {}),
          }),
        );
        chats.push(...answer.chats);
        cursor = answer.next;
      } while (cursor !== undefined);
      return chats;
    },

    searchChats(
      sourceChatId: string,
      query: string,
      limit: number | undefined,
      asking: Asking,
    ): Promise<PatchSearchChatsResponseEvent> {
      return askForList(
        {
          offline: 'patch_search_chats: the server link is offline; cannot search chats',
          timeoutMs: SEARCH_TIMEOUT_MS,
          timeoutMessage: 'patch_search_chats: the server did not answer within 30s',
        },
        sourceChatId,
        asking,
        (common) => ({
          type: 'patch.search_chats.request',
          ...common,
          query,
          ...(limit !== undefined ? { limit } : {}),
        }),
      );
    },

    /** The last lines of a host's daemon log, the host named directly or as the owner of `chatId`. */
    async hostLog(
      sourceChatId: string,
      target: { host: string } | { chatId: string },
      lines: number | undefined,
      asking: Asking,
    ): Promise<{ hostId: string; path: string; lines: string[] }> {
      const answer = await ask({
        offline: 'patch_host_log: the server link is offline; cannot read the log',
        timeoutMs: HOST_LOG_TIMEOUT_MS,
        timeoutMessage: 'patch_host_log: the server did not answer within 30s',
        build: (requestId) => ({
          type: 'patch.host_log.request',
          requestId,
          sourceChatId,
          ...target,
          ...(lines !== undefined ? { lines } : {}),
          ...asking,
        }),
      });
      throwIfSensitive(answer.sensitive);
      if (!answer.ok || !answer.result) {
        throw new Error(`patch_host_log: ${answer.error?.message ?? 'the server gave no log'}`);
      }
      return answer.result;
    },

    activity(
      sourceChatId: string,
      window: ActivityWindow,
      asking: Asking,
    ): Promise<PatchActivityResponseEvent> {
      return askForList(
        {
          offline: 'patch_activity: the server link is offline; cannot read activity',
          timeoutMs: ACTIVITY_TIMEOUT_MS,
          timeoutMessage: 'patch_activity: the server did not answer within 45s',
        },
        sourceChatId,
        asking,
        (common) => ({ type: 'patch.activity.request', ...common, ...window }),
      );
    },

    timers: (req: TimerRequest): Promise<string> =>
      timersOrScreens('timers', (requestId) => ({ type: 'timers.request', requestId, ...req })),
    screens: (req: ScreenRequest): Promise<string> =>
      timersOrScreens('screens', (requestId) => ({ type: 'screens.request', requestId, ...req })),
  };
}

export type ServerAsk = ReturnType<typeof createServerAsk>;
