// The host's account-wide asks of the Patch server: emit a request, wait for the matching `.response` on the link, keyed by (type, key). Offline or unanswered asks throw.

import { randomUUID } from 'node:crypto';
import { LIST_CHATS_MAX_LIMIT } from '@patch/wire';
import type {
  PatchActivityResponseEvent,
  PatchHostLogResponseEvent,
  PatchListChatsResponseEvent,
  PatchSearchChatsResponseEvent,
  ScreenRequest,
  TimerRequest,
  TimersResponseEvent,
  ScreensResponseEvent,
  WireEvent,
} from '@patch/wire';
import type { LinkPort } from './linkPort.js';
import { rows, type FrameTable } from './link/router.js';
import { RemoteRelayError } from './remote-relay.js';

export type AccountChat = PatchListChatsResponseEvent['chats'][number];

const LIST_CHATS_TIMEOUT_MS = 10_000;
const SEARCH_TIMEOUT_MS = 30_000;
// Must outlast the server's own per-host retries (ACTIVITY_READ_ATTEMPTS x timeout).
const ACTIVITY_TIMEOUT_MS = 45_000;
const TIMERS_SCREENS_TIMEOUT_MS = 15_000;
// The server's own wait on the host is 10s per round trip, and a log read makes two.
const HOST_LOG_TIMEOUT_MS = 30_000;

type ServerAnswer =
  | PatchListChatsResponseEvent
  | PatchSearchChatsResponseEvent
  | PatchActivityResponseEvent
  | PatchHostLogResponseEvent
  | TimersResponseEvent
  | ScreensResponseEvent;

export interface ServerAskDeps extends Pick<LinkPort, 'send' | 'isLinkOnline'> {
  /** Thrown when a timers/screens ask is answered with a refusal. */
  refusal: (message: string) => Error;
}

export function createServerAsk(deps: ServerAskDeps) {
  const waiters = new Map<string, Array<(answer: ServerAnswer) => void>>();

  const ask = async <T extends ServerAnswer>(opts: {
    response: T['type'];
    key: string;
    offline: string;
    timeoutMs: number;
    timeoutMessage: string;
    request: WireEvent;
  }): Promise<T> => {
    if (!deps.isLinkOnline()) throw new Error(opts.offline);
    const slot = `${opts.response}:${opts.key}`;
    return await new Promise<T>((resolve, reject) => {
      const queue = waiters.get(slot) ?? [];
      const onAnswer = (answer: ServerAnswer): void => {
        clearTimeout(timer);
        resolve(answer as T);
      };
      const timer = setTimeout(() => {
        const idx = queue.indexOf(onAnswer);
        if (idx >= 0) queue.splice(idx, 1);
        if (queue.length === 0 && waiters.get(slot) === queue) waiters.delete(slot);
        reject(new Error(opts.timeoutMessage));
      }, opts.timeoutMs);
      timer.unref();
      queue.push(onAnswer);
      waiters.set(slot, queue);
      deps.send(opts.request);
    });
  };

  const answer = (slot: string, event: ServerAnswer): void => {
    const queue = waiters.get(slot);
    const next = queue?.shift();
    if (queue && queue.length === 0) waiters.delete(slot);
    next?.(event);
  };

  const timersOrScreens = async (
    what: 'timers' | 'screens',
    build: (requestId: string) => WireEvent,
  ): Promise<string> => {
    const requestId = `${what}-${randomUUID()}`;
    const answer = await ask<TimersResponseEvent | ScreensResponseEvent>({
      response: `${what}.response`,
      key: requestId,
      offline: `The ${what} are kept by the server, and the link to it is offline.`,
      timeoutMs: TIMERS_SCREENS_TIMEOUT_MS,
      timeoutMessage: `The server did not answer the ${what} request within 15 seconds.`,
      request: build(requestId),
    });
    // A refusal ("no timer matches pasta") is an answer for the voice to say, not a host failure.
    if (!answer.ok) throw deps.refusal(answer.message);
    return answer.message;
  };

  return {
    /** The link frames that answer these asks, keyed by sourceChatId or requestId. */
    frames: {
      ...rows(
        ['patch.list_chats.response', 'patch.search_chats.response', 'patch.activity.response'],
        (event) => answer(`${event.type}:${event.sourceChatId}`, event),
      ),
      ...rows(['patch.host_log.response', 'timers.response', 'screens.response'], (event) =>
        answer(`${event.type}:${event.requestId}`, event),
      ),
    } satisfies FrameTable,

    /** Every chat on the account with the host each lives on. */
    async accountChats(
      sourceChatId: string,
      scope?: 'archived' | 'all' | 'open',
    ): Promise<AccountChat[]> {
      // The server answers one page at a time; an unpaged ask stops at LIST_CHATS_DEFAULT_LIMIT, which hid
      // every older chat from `chats get`, prefix and name lookups, and the open-chats total.
      const chats: AccountChat[] = [];
      let cursor: string | undefined;
      do {
        const answer = await ask<PatchListChatsResponseEvent>({
          response: 'patch.list_chats.response',
          key: sourceChatId,
          offline: 'patch_list_chats: the server link is offline; cannot list chats',
          timeoutMs: LIST_CHATS_TIMEOUT_MS,
          timeoutMessage: `listing chats: the server did not answer within ${LIST_CHATS_TIMEOUT_MS / 1000}s`,
          request: {
            type: 'patch.list_chats.request',
            sourceChatId,
            ...(scope !== undefined ? { scope } : {}),
            limit: LIST_CHATS_MAX_LIMIT,
            ...(cursor !== undefined ? { cursor } : {}),
          },
        });
        chats.push(...answer.chats);
        cursor = answer.next;
      } while (cursor !== undefined);
      return chats;
    },

    searchChats(
      sourceChatId: string,
      query: string,
      limit?: number,
    ): Promise<PatchSearchChatsResponseEvent> {
      return ask<PatchSearchChatsResponseEvent>({
        response: 'patch.search_chats.response',
        key: sourceChatId,
        offline: 'patch_search_chats: the server link is offline; cannot search chats',
        timeoutMs: SEARCH_TIMEOUT_MS,
        timeoutMessage: 'patch_search_chats: the server did not answer within 30s',
        request: {
          type: 'patch.search_chats.request',
          sourceChatId,
          query,
          ...(limit !== undefined ? { limit } : {}),
        },
      });
    },

    /** The last lines of a host's daemon log, the host named directly or as the owner of `chatId`. */
    async hostLog(
      sourceChatId: string,
      target: { host: string } | { chatId: string },
      lines?: number,
    ): Promise<{ hostId: string; path: string; lines: string[] }> {
      const requestId = randomUUID();
      const answer = await ask<PatchHostLogResponseEvent>({
        response: 'patch.host_log.response',
        key: requestId,
        offline: 'patch_host_log: the server link is offline; cannot read the log',
        timeoutMs: HOST_LOG_TIMEOUT_MS,
        timeoutMessage: 'patch_host_log: the server did not answer within 30s',
        request: {
          type: 'patch.host_log.request',
          requestId,
          sourceChatId,
          ...target,
          ...(lines !== undefined ? { lines } : {}),
        },
      });
      if (!answer.ok || !answer.result) {
        throw new Error(`patch_host_log: ${answer.error?.message ?? 'the server gave no log'}`);
      }
      return answer.result;
    },

    async activity(
      sourceChatId: string,
      since: number,
      until: number,
      messagesCursor?: number,
      limit?: number,
      includeSessions?: boolean,
      sessionsCursor?: number,
    ): Promise<PatchActivityResponseEvent> {
      const answer = await ask<PatchActivityResponseEvent>({
        response: 'patch.activity.response',
        key: sourceChatId,
        offline: 'patch_activity: the server link is offline; cannot read activity',
        timeoutMs: ACTIVITY_TIMEOUT_MS,
        timeoutMessage: 'patch_activity: the server did not answer within 45s',
        request: {
          type: 'patch.activity.request',
          sourceChatId,
          since,
          until,
          ...(messagesCursor !== undefined ? { messagesCursor } : {}),
          ...(includeSessions ? { includeSessions } : {}),
          ...(sessionsCursor !== undefined ? { sessionsCursor } : {}),
          ...(limit !== undefined ? { limit } : {}),
        },
      });
      if (answer.error) throw new RemoteRelayError(answer.error.code, answer.error.message);
      return answer;
    },

    timers: (req: TimerRequest): Promise<string> =>
      timersOrScreens('timers', (requestId) => ({ type: 'timers.request', requestId, ...req })),
    screens: (req: ScreenRequest): Promise<string> =>
      timersOrScreens('screens', (requestId) => ({ type: 'screens.request', requestId, ...req })),
  };
}

export type ServerAsk = ReturnType<typeof createServerAsk>;
