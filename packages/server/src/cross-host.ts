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

import type { Logger } from 'pino';
import type { ChatErrorCode, WireEvent } from '@patch/wire';
import type { HostLink } from './host-link.js';
import type { Registry } from './registry.js';
import type { ActivityReader } from './activity.js';
import type { ChatState } from './chat-state.js';
import type { RecordStore } from './record-store.js';
import { answerListChats } from './chat-list.js';
import { searchChats } from './chat-search.js';
import type { Store } from './store.js';
import { chatHistory, peekChat } from './agent-reads.js';
import { registerChatActionRelay, BRIDGE_SURFACE_ID } from './chat-actions-relay.js';
import { reachGate, switchOff } from './reach-gate.js';
import { askedAt, replyAfter } from './reply-from-record.js';
import type { TimerService } from './timers.js';
import type { ScreenService } from './screens.js';
import type { TvService } from './tv.js';

export interface CrossHostBridgeDeps {
  logger: Logger;
  hostLink: HostLink;
  registry: Registry;
  activity: ActivityReader;
  records: RecordStore;
  chatState: ChatState;
  store: Pick<Store, 'roster' | 'search'>;
  /** Voice timers and alarms; a host's voice tools act on these. */
  timers?: TimerService;
  /** What each screen shows; a host's screen tools act on these. */
  screens?: ScreenService;
  /** The TV's tools (`tv_*` actions of a screens request). */
  tv?: TvService;
  /** Whether Settings → Experimental features → Screens and TV is on. */
  experimentalScreens?: () => boolean;
  /** The account switch `agentsControlChats` (Settings → Agent). */
  agentsControlChats: () => boolean;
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
    agentsControlChats,
  } = deps;

  const gate = reachGate(chatState, agentsControlChats);
  const unrelay = registerChatActionRelay({ logger, hostLink, chatState, registry, gate });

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
      /** Where the message sits in the record, once it is there. */
      at?: number;
    }
  >();

  /** Answer a reply wait if the record now holds its outcome. */
  const settleReply = async (requestId: string): Promise<void> => {
    const wait = replyWaits.get(requestId);
    if (!wait) return;
    wait.at ??= await askedAt(records, wait.targetChatId, wait.localId);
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

  const waitForReply = async (
    event: Extract<WireEvent, { type: 'patch.reply.request' }>,
    fromHostId: string,
  ): Promise<void> => {
    const refuse = (error: { code: ChatErrorCode; message: string }): void => {
      hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'patch.reply.response',
        requestId: event.requestId,
        sourceChatId: event.sourceChatId,
        targetChatId: event.targetChatId,
        ok: false,
        error,
      });
    };
    if (!(await chatState.open(event.targetChatId))) {
      return refuse({ code: 'chat_not_found', message: `no such chat: ${event.targetChatId}` });
    }
    if (!(await gate.mayReach(event.sourceChatId, event.targetChatId))) {
      return refuse(switchOff("Waiting for that chat's reply"));
    }
    replyWaits.set(event.requestId, {
      fromHostId,
      sourceChatId: event.sourceChatId,
      targetChatId: event.targetChatId,
      localId: event.localId,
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
        gate.sees(event.sourceChatId).then((sees) => answerListChats(deps, event, sees)),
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
      const answer = gate
        .sees(event.sourceChatId)
        .then((sees) => searchChats(deps, event.query, event.limit, sees))
        .then((found) => ({
          type: 'patch.search_chats.response' as const,
          sourceChatId: event.sourceChatId,
          query: event.query,
          ...found,
        }));
      answerOrLog(event.type, caller, answer);
      return;
    }

    if (event.type === 'patch.activity.request') {
      if (fromHostId === null) return;
      const caller = fromHostId;
      void gate
        .confined(event.sourceChatId)
        .then((confined) =>
          confined
            ? { error: switchOff('patch_activity'), messages: [], messagesTruncated: false }
            : activity.query({
                since: event.since,
                until: event.until,
                ...(event.messagesCursor !== undefined
                  ? { messagesCursor: event.messagesCursor }
                  : {}),
                ...(event.includeSessions !== undefined
                  ? { includeSessions: event.includeSessions }
                  : {}),
                ...(event.sessionsCursor !== undefined
                  ? { sessionsCursor: event.sessionsCursor }
                  : {}),
                ...(event.limit !== undefined ? { limit: event.limit } : {}),
              }),
        )
        .then((result) => {
          hostLink.sendTo(caller, BRIDGE_SURFACE_ID, {
            type: 'patch.activity.response',
            sourceChatId: event.sourceChatId,
            ...result,
          });
        })
        .catch((err: unknown) => {
          // The caller is blocked on this frame; it times out on its own, but the
          // reason has to be somewhere findable.
          logger.error({ err, from: caller }, 'patch.activity.request could not be answered');
        });
      return;
    }

    if (event.type === 'patch.peek.request' || event.type === 'patch.history.request') {
      // Answered here, from the server's record and status (spec/03 §
      // Cross-chat tools), whichever host owns the chat and whether or not it
      // is online. No requestId: an older host's audit record of a read it did
      // itself, with nobody waiting on an answer.
      if (fromHostId === null || event.requestId === undefined) return;
      const reads = { chatState, records };
      const read = async () => {
        if (!(await gate.mayReach(event.sourceChatId, event.targetChatId))) {
          const tool = event.type === 'patch.peek.request' ? 'patch_peek' : 'patch_history';
          return { ok: false as const, error: switchOff(tool) };
        }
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
