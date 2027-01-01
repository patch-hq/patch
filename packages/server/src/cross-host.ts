// Cross-chat tools that the server answers itself (spec/03 § Cross-chat tools).
// Acting on a chat (send, stop, spawn) is routed by `chat-actions-relay.ts`.
//
//   1. `patch.list_chats.request` is answered from the server's chat index,
//      because only the server sees every host's chats. Each entry names the
//      host it lives on, so the calling agent can address it afterwards.
//   2. `patch.search_chats.request` is answered by `chat-search.ts` from the
//      chat index and the server's record.
//   3. `patch.peek.request` / `patch.history.request` are answered here from
//      the server's record and chat status (`agent-reads.ts`); no host is
//      asked, so a chat on an offline host reads like any other.
//   4. `patch.reply.request` is answered from the server's record too
//      (`reply-from-record.ts`), once the turn that took the named message has
//      ended: at once if it already has, otherwise as the chat's host reports it.
//
// NO FALLBACK: a call naming a chatId no host has ever reported is refused with
// an error naming the problem, returned to the CALLING host so the tool call
// resolves inside the turn rather than hanging.

import type { AppItemStore } from './app-items/store.js';
import type { LostChats } from './lost-chats.js';
import type { RefuseAway } from './host-away-refusal.js';
import type { Logger } from 'pino';
import { HOST_CALLER_ID, type ChatErrorCode, type ChatSummary, type WireEvent } from '@patch/wire';
import { CANNOT_SAY_WHO_ASKS, saysWhichChat, type HostLink } from './host-link.js';
import type { Registry } from './registry.js';
import type { ActivityReader } from './activity.js';
import type { ChatState } from './chat-state.js';
import type { RecordStore } from './record-store.js';
import { listChatsPage } from './chat-list.js';
import { searchChats } from './chat-search.js';
import type { Store } from './store.js';
import { chatHistory, peekChat } from './agent-reads.js';
import type { ChatSubscriptions } from './pending-work.js';
import { registerChatActionRelay, BRIDGE_SURFACE_ID } from './chat-actions-relay.js';
import type { ApprovalRequired, Refusal } from '@patch/wire/access';
import { accessFields, wordsFor } from './permissions/answer.js';
import type { Asker, Permissions, Uses } from './permissions/permit.js';
import { use } from './permissions/stance.js';
import { askedAt, replyAfter } from './reply-from-record.js';
import { SentMessages } from './sent-messages.js';
import type { TimerService } from './timers.js';
import type { ScreenService } from './screens.js';
import type { TvService } from './tv.js';

type ListRequest = Extract<
  WireEvent,
  { type: 'patch.list_chats.request' | 'patch.search_chats.request' | 'patch.activity.request' }
>;

export interface CrossHostBridgeDeps {
  logger: Logger;
  hostLink: HostLink;
  registry: Registry;
  activity: ActivityReader;
  records: RecordStore;
  chatState: ChatState;
  store: Pick<Store, 'roster' | 'search'>;
  subscriptions: ChatSubscriptions;
  /** Voice timers and alarms; a host's voice tools act on these. */
  timers?: TimerService;
  /** What each screen shows; a host's screen tools act on these. */
  screens?: ScreenService;
  /** The TV's tools (`tv_*` actions of a screens request). */
  tv?: TvService;
  /** Whether Settings → Experimental features → Screens and TV is on. */
  experimentalScreens?: () => boolean;
  permissions: Permissions;
  refuseAway: RefuseAway;
  lostChats: Pick<LostChats, 'entry'>;
  appItems: Pick<AppItemStore, 'waitingPosts'>;
}

export function registerCrossHostBridge(deps: CrossHostBridgeDeps): () => void {
  const {
    logger,
    hostLink,
    registry,
    activity,
    records,
    chatState,
    timers,
    screens,
    tv,
    experimentalScreens,
    permissions,
    refuseAway,
    lostChats,
    appItems,
  } = deps;

  const sentMessages = new SentMessages();
  const unrelay = registerChatActionRelay({
    logger,
    hostLink,
    chatState,
    registry,
    permissions,
    refuseAway,
    sentMessages,
    lostChats,
  });

  /** Why an agent may not read this now, as its answer says it. The host's own person reads any chat. */
  const unreadable = async (
    event: {
      type: string;
      sourceChatId: string;
      targetChatId: string;
      approvalId?: string | undefined;
      restricted?: true | undefined;
    },
    hostId: string,
    what: 'recent' | 'history' | 'reply',
    runs: object,
  ) => {
    if (event.sourceChatId === HOST_CALLER_ID) return undefined;
    const { sourceChatId, targetChatId, approvalId, restricted } = event;
    const permission = await permissions.permit({
      asker: { hostId, chatId: sourceChatId, approvalId, restricted },
      uses: [use('chat.read', { chat: targetChatId, what })],
      runs: { op: event.type, ...runs },
    });
    if (permission.ok) return undefined;
    const { refusal: sensitive } = permission;
    const code: ChatErrorCode = 'forbidden';
    return {
      ok: false as const,
      error: { code, message: wordsFor(sensitive) },
      ...accessFields(sensitive),
    };
  };

  /** Which chats a list shows its asker, or why it is given none. Only a host that says it can wait is asked about. */
  const listing = async (
    event: ListRequest,
    hostId: string,
    what: 'chats' | 'search' | 'activity',
  ): Promise<
    | { shown: (row: ChatSummary) => boolean; sensitive?: undefined }
    | { sensitive: ApprovalRequired | Refusal }
  > => {
    const { sourceChatId: chatId, approvalId, restricted } = event;
    const asker: Asker = { hostId, chatId, approvalId, restricted };
    if (!event.mayAsk || chatId === HOST_CALLER_ID) return { shown: await permissions.sees(asker) };
    const uses: Uses = [use('chats.see', { what })];
    const permission = await permissions.permit({ asker, uses, runs: null });
    return permission.ok ? { shown: () => true } : { sensitive: permission.refusal };
  };
  const echoed = ({ sourceChatId, requestId }: ListRequest) => ({
    sourceChatId,
    ...(requestId === undefined ? {} : { requestId }),
  });

  /**
   * requestId → a `patch.reply.request` whose turn has not ended yet. Checked
   * against the record whenever the target chat's host reports a message, a
   * turn's end or an error; dropped when the asking host goes offline, which
   * fails its own wait.
   */
  const replyWaits = new Map<
    string,
    {
      fromHostId: string;
      sourceChatId: string;
      targetChatId: string;
      localId: string;
      /** The chat the message must be from: set when the wait was let through as its sender. */
      from?: string | undefined;
      /** Where the message sits in the record, once it is there. */
      at?: number;
    }
  >();

  /** Answer a reply wait if the record now holds its outcome. */
  const settleReply = async (requestId: string): Promise<void> => {
    const wait = replyWaits.get(requestId);
    if (!wait) return;
    wait.at ??= await askedAt(records, wait.targetChatId, wait.localId, wait.from);
    if (wait.at === undefined) return;
    const outcome = await replyAfter(records, wait.targetChatId, wait.at);
    if (outcome.state === 'waiting' || !replyWaits.delete(requestId)) return;
    hostLink.sendTo(wait.fromHostId, BRIDGE_SURFACE_ID, {
      type: 'patch.reply.response',
      requestId,
      sourceChatId: wait.sourceChatId,
      targetChatId: wait.targetChatId,
      ...(outcome.state === 'answered'
        ? { ok: true, result: { text: outcome.text } }
        : { ok: false, error: { code: 'sdk_error', message: outcome.message } }),
    });
  };

  const unsubscribeHostStatus = hostLink.onHostStatus((hostId, status) => {
    if (status !== 'offline') return;
    for (const [requestId, wait] of replyWaits) {
      if (wait.fromHostId === hostId) replyWaits.delete(requestId);
    }
  });

  /** The caller times out on its own; the reason has to be somewhere findable. */
  const answerOrLog = (type: string, caller: string, answer: Promise<WireEvent>): void => {
    answer.then(
      (response) => hostLink.sendTo(caller, BRIDGE_SURFACE_ID, response),
      (err: unknown) => logger.error({ err, from: caller }, `${type} could not be answered`),
    );
  };

  /** Whether the asking chat sent the message itself: sending it was asked about, and its reply comes with it. */
  const sentIt = async (
    event: Extract<WireEvent, { type: 'patch.reply.request' }>,
    hostId: string,
  ): Promise<boolean> => {
    const { sourceChatId, targetChatId, localId } = event;
    if (!(await permissions.isItself({ hostId, chatId: sourceChatId }))) return false;
    return (
      sentMessages.has({ sourceChatId, targetChatId, localId }) ||
      (await askedAt(records, targetChatId, localId, sourceChatId)) !== undefined
    );
  };

  const waitForReply = async (
    event: Extract<WireEvent, { type: 'patch.reply.request' }>,
    fromHostId: string,
  ): Promise<void> => {
    const refuse = (
      why: { ok: false; error: { code: ChatErrorCode; message: string } } & Partial<
        ReturnType<typeof accessFields>
      >,
    ): void => {
      hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'patch.reply.response',
        requestId: event.requestId,
        sourceChatId: event.sourceChatId,
        targetChatId: event.targetChatId,
        ...why,
      });
    };
    if (!(await chatState.open(event.targetChatId))) {
      const message = `no such chat: ${event.targetChatId}`;
      return refuse({ ok: false, error: { code: 'chat_not_found', message } });
    }
    const own = await sentIt(event, fromHostId);
    if (!own) {
      const denied = await unreadable(event, fromHostId, 'reply', { localId: event.localId });
      if (denied) return refuse(denied);
    }
    replyWaits.set(event.requestId, {
      fromHostId,
      sourceChatId: event.sourceChatId,
      targetChatId: event.targetChatId,
      localId: event.localId,
      from: own ? event.sourceChatId : undefined,
    });
    await settleReply(event.requestId);
  };

  /** A wait ends when the record takes what it was waiting for: a message, a turn's end or an error. */
  const unsubscribeRecord = records.onCommit((chatIds) => {
    for (const [requestId, wait] of replyWaits) {
      if (chatIds.includes(wait.targetChatId)) {
        void settleReply(requestId).catch((err: Error) =>
          logger.error({ err: err.message, requestId }, 'reply wait: could not read the record'),
        );
      }
    }
  });

  const unsubscribe = hostLink.onEvent((event: WireEvent, fromHostId: string | null) => {
    if (event.type === 'patch.reply.request') {
      if (fromHostId === null) return;
      void waitForReply(event, fromHostId).catch((err: Error) =>
        logger.error(
          { err: err.message, requestId: event.requestId },
          'reply wait: could not read the record',
        ),
      );
      return;
    }

    if (event.type === 'patch.list_chats.request') {
      if (fromHostId === null) return;
      const caller = fromHostId;
      answerOrLog(
        event.type,
        caller,
        listing(event, caller, 'chats').then(async (list) => ({
          type: 'patch.list_chats.response',
          ...echoed(event),
          ...(list.sensitive
            ? { ...accessFields(list.sensitive), chatCount: 0, chats: [] }
            : await listChatsPage(deps, event, list.shown)),
        })),
      );
      return;
    }

    if (event.type === 'timers.request') {
      if (fromHostId === null) return;
      const outcome = timers
        ? timers.handle(event)
        : { ok: false, message: 'Timers are not available on this server.' };
      hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'timers.response',
        requestId: event.requestId,
        ...outcome,
      });
      return;
    }

    if (event.type === 'screens.request') {
      if (fromHostId === null) return;
      const caller = fromHostId;
      const reply = (outcome: { ok: boolean; message: string }): void => {
        hostLink.sendTo(caller, BRIDGE_SURFACE_ID, {
          type: 'screens.response',
          requestId: event.requestId,
          ...outcome,
        });
      };
      if (!experimentalScreens?.()) {
        reply({
          ok: false,
          message:
            'Screens and TV are experimental: turn on Settings → Experimental features → Screens and TV first',
        });
      } else if (
        (event.bedtimeStart !== undefined || event.bedtimeEnd !== undefined) &&
        !saysWhichChat(hostLink, caller)
      ) {
        reply({ ok: false, message: CANNOT_SAY_WHO_ASKS });
      } else if (event.action.startsWith('tv_')) {
        // The TV answers over the network, so this reply comes later.
        void (
          tv
            ? tv.handle(event)
            : Promise.resolve({ ok: false, message: 'The TV is not available on this server.' })
        )
          .catch((err: unknown) => {
            logger.error(
              { err, from: caller, action: event.action },
              'screens.request: the TV failed',
            );
            return { ok: false, message: `The TV failed: ${(err as Error).message}` };
          })
          .then(reply);
      } else {
        reply(
          screens
            ? screens.handle(event)
            : { ok: false, message: 'Screens are not available on this server.' },
        );
      }
      return;
    }

    if (event.type === 'patch.search_chats.request') {
      if (fromHostId === null) return;
      const caller = fromHostId;
      answerOrLog(
        event.type,
        caller,
        listing(event, caller, 'search').then(async (list) => ({
          type: 'patch.search_chats.response',
          ...echoed(event),
          query: event.query,
          ...(list.sensitive
            ? { ...accessFields(list.sensitive), results: [], truncated: false, chatsWithoutLog: 0 }
            : await searchChats(deps, event.query, event.limit, list.shown)),
        })),
      );
      return;
    }

    if (event.type === 'patch.activity.request') {
      if (fromHostId === null) return;
      const caller = fromHostId;
      const { since, until, messagesCursor, includeSessions, sessionsCursor, limit } = event;
      answerOrLog(
        event.type,
        caller,
        listing(event, caller, 'activity').then(async (list) => ({
          type: 'patch.activity.response',
          ...echoed(event),
          ...(list.sensitive
            ? { ...accessFields(list.sensitive), messages: [], messagesTruncated: false }
            : await activity.query({
                since,
                until,
                sees: list.shown,
                ...(messagesCursor !== undefined ? { messagesCursor } : {}),
                ...(includeSessions !== undefined ? { includeSessions } : {}),
                ...(sessionsCursor !== undefined ? { sessionsCursor } : {}),
                ...(limit !== undefined ? { limit } : {}),
              })),
        })),
      );
      return;
    }

    if (event.type === 'patch.peek.request' || event.type === 'patch.history.request') {
      // Answered here, from the server's record and status (spec/03 §
      // Cross-chat tools), whichever host owns the chat and whether or not it
      // is online. No requestId: an older host's audit record of a read it did
      // itself, with nobody waiting on an answer.
      if (fromHostId === null || event.requestId === undefined) return;
      const reads = { chatState, records, appItems, subscriptions: deps.subscriptions };
      const read = async () => {
        const peek = event.type === 'patch.peek.request';
        const denied = await unreadable(event, fromHostId, peek ? 'recent' : 'history', {
          limit: event.limit,
          fromSeq: peek ? undefined : event.fromSeq,
        });
        if (denied) return denied;
        return event.type === 'patch.peek.request'
          ? peekChat(reads, event.targetChatId, event.limit)
          : chatHistory(reads, event.targetChatId, event.fromSeq, event.limit);
      };
      void read().then(
        (outcome) => {
          if (!outcome.ok) {
            logger.warn(
              { from: fromHostId, target: event.targetChatId, code: outcome.error.code },
              `${event.type} refused`,
            );
          }
          hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
            type:
              event.type === 'patch.peek.request'
                ? 'patch.peek.response'
                : 'patch.history.response',
            requestId: event.requestId,
            sourceChatId: event.sourceChatId,
            targetChatId: event.targetChatId,
            ...outcome,
          });
        },
        (err: Error) =>
          logger.error({ err: err.message, type: event.type }, 'could not read the record'),
      );
      return;
    }
  });

  return () => {
    replyWaits.clear();
    unrelay();
    unsubscribeHostStatus();
    unsubscribeRecord();
    unsubscribe();
  };
}
