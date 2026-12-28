// The host's account-wide asks of the Patch server: emit a request, wait for the matching `.response` on the link, by its request. Offline or unanswered asks throw.

import { randomUUID } from 'node:crypto';
import { HOST_CALLER_ID, LIST_CHATS_MAX_LIMIT } from '@patch/wire';
import type {
  PatchActivityRequestEvent,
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
import { serverTooOld, throwIfSensitive, type Asking } from './permission/asking.js';
import { rows, type FrameTable } from './link/router.js';
import { deadline } from './deadline.js';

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
  const waiting: Array<{
    response: ServerAnswer['type'];
    requestId: string;
    sourceChatId?: string;
    resolve: (answer: ServerAnswer) => void;
  }> = [];

  const ask = async <T extends ServerAnswer>(opts: {
    response: T['type'];
    requestId: string;
    sourceChatId?: string;
    offline: string;
    timeoutMs: number;
    timeoutMessage: string;
    request: WireEvent;
  }): Promise<T> => {
    if (!deps.isLinkOnline()) throw new Error(opts.offline);
    const { response, requestId, sourceChatId } = opts;
    return await new Promise<T>((resolve, reject) => {
      const entry = {
        response,
        requestId,
        ...(sourceChatId === undefined ? {} : { sourceChatId }),
        resolve: (answer: ServerAnswer): void => {
          cancel();
          resolve(answer as T);
        },
      };
      const cancel = deadline(opts.timeoutMs, () => {
        const at = waiting.indexOf(entry);
        if (at !== -1) waiting.splice(at, 1);
        reject(new Error(opts.timeoutMessage));
      });
      waiting.push(entry);
      deps.send(opts.request);
    });
  };

  const answer = (event: ServerAnswer): void => {
    // A server below protocol 28 answers a list by its chat alone, in the order it was asked.
    const at = waiting.findIndex(
      (w) =>
        w.response === event.type &&
        (event.requestId === undefined
          ? 'sourceChatId' in event && w.sourceChatId === event.sourceChatId
          : w.requestId === event.requestId),
    );
    if (at !== -1) waiting.splice(at, 1)[0]!.resolve(event);
  };

  /** An ask for a list of the whole account; the person asked about it is the gate's to wait for. */
  const askForList = async <
    T extends
      | PatchListChatsResponseEvent
      | PatchSearchChatsResponseEvent
      | PatchActivityResponseEvent,
  >(
    opts: Omit<Parameters<typeof ask<T>>[0], 'requestId' | 'request' | 'sourceChatId'>,
    sourceChatId: string,
    asking: Asking | undefined,
    build: (
      common: { sourceChatId: string; requestId: string; mayAsk?: true } & Asking,
    ) => WireEvent,
  ): Promise<T> => {
    const requestId = randomUUID();
    const answer = await ask<T>({
      ...opts,
      requestId,
      sourceChatId,
      request: build({ sourceChatId, requestId, ...(asking && { mayAsk: true, ...asking }) }),
    } as Parameters<typeof ask<T>>[0]);
    // Such a server left out what it would have to ask about, and did not say so.
    if (asking && answer.requestId === undefined && sourceChatId !== HOST_CALLER_ID) {
      throw serverTooOld();
    }
    throwIfSensitive(answer.sensitive);
    return answer;
  };

  const timersOrScreens = async (
    what: 'timers' | 'screens',
    build: (requestId: string) => WireEvent,
  ): Promise<string> => {
    const requestId = `${what}-${randomUUID()}`;
    const answer = await ask<TimersResponseEvent | ScreensResponseEvent>({
      response: `${what}.response`,
      requestId,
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
    /** The link frames that answer these asks. */
    frames: rows(
      [
        'patch.list_chats.response',
        'patch.search_chats.response',
        'patch.activity.response',
        'patch.host_log.response',
        'timers.response',
        'screens.response',
      ],
      answer,
    ) satisfies FrameTable,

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
        const answer = await askForList<PatchListChatsResponseEvent>(
          {
            response: 'patch.list_chats.response',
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
      return askForList<PatchSearchChatsResponseEvent>(
        {
          response: 'patch.search_chats.response',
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
      const requestId = randomUUID();
      const answer = await ask<PatchHostLogResponseEvent>({
        response: 'patch.host_log.response',
        requestId,
        offline: 'patch_host_log: the server link is offline; cannot read the log',
        timeoutMs: HOST_LOG_TIMEOUT_MS,
        timeoutMessage: 'patch_host_log: the server did not answer within 30s',
        request: {
          type: 'patch.host_log.request',
          requestId,
          sourceChatId,
          ...target,
          ...(lines !== undefined ? { lines } : {}),
          ...asking,
        },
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
      return askForList<PatchActivityResponseEvent>(
        {
          response: 'patch.activity.response',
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
