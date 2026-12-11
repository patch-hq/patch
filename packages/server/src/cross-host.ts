// Cross-chat tools across hosts (spec/03 § Cross-chat tools).
//
// "A cross-chat call whose target is on the calling chat's own host is
// short-circuited in-process. One naming another host goes over these frames,
// relayed by the server to that host."
//
// Jobs living here:
//
//   1. `patch.spawn` naming a host OTHER than the one that raised it is
//      relayed to that host, which creates the chat there, and that
//      host's `patch.spawn.response` is relayed BACK to the caller — the
//      calling agent is blocked on it inside its turn, so a refusal there has
//      to arrive here rather than only in the target's log. A frame naming the
//      raising host is its own audit record and is NOT relayed (that would
//      spawn the chat twice).
//   2. `patch.list_chats.request` is answered from the server's chat index,
//      because only the server sees every host's chats. Each entry names the
//      host it lives on, so the calling agent can address it afterwards.
//   2b. `patch.search_chats.request` is answered by `chat-search.ts` from the
//      chat index and the server's record.
//   2c. `patch.peek.request` / `patch.history.request` are answered here from
//      the server's record and chat status (`agent-reads.ts`); no host is
//      asked, so a chat on an offline host reads like any other.
//   2d. `patch.reply.request` is answered from the server's record too
//      (`reply-from-record.ts`), once the turn that took the named message has
//      ended: at once if it already has, otherwise as the chat's host reports it.
//   3. `patch.send_to` / `patch.stop` carrying a `requestId` are relayed to
//      whichever host the chat index says OWNS `targetChatId` — resolved here
//      rather than by the caller naming a host, because `patch_send_to` takes
//      only a chatId (an agent learns which chat lives where from
//      `patch_list_chats`, not the other way round). The owning host's
//      `.response` is relayed back the same way a spawn's is. A request with no
//      `requestId` is a same-host call already resolved in-process, kept on the
//      wire only as an audit record, and is never relayed (mirrors
//      `patch.spawn`'s own-host case).
//
// NO FALLBACK: a call naming an unregistered or offline host, or a chatId no
// host has ever reported, is refused with an error naming the problem,
// returned to the CALLING host so the tool call resolves inside the turn
// rather than hanging.

import type { Logger } from 'pino';
import { OUT_OF_BAND_SEQ, type ChatErrorCode, type ChatQuery, type WireEvent } from '@patch/wire';
import { ordered } from './chat-query.js';
import type { HostLink } from './host-link.js';
import type { ChatRegistry } from './chat-registry.js';
import type { Registry } from './registry.js';
import type { ActivityReader } from './activity.js';
import type { ChatLogStore } from './chat-log-store.js';
import { searchChats } from './chat-search.js';
import { chatHistory, peekChat } from './agent-reads.js';
import { replyFromRecord } from './reply-from-record.js';
import type { TimerService } from './timers.js';
import type { ScreenService } from './screens.js';
import type { TvService } from './tv.js';

/** Surface id used for server-originated frames on the host link. */
const BRIDGE_SURFACE_ID = 'cross-host-bridge';

export interface CrossHostBridgeDeps {
  logger: Logger;
  hostLink: HostLink;
  chatRegistry: ChatRegistry;
  registry: Registry;
  activity: ActivityReader;
  chatLogStore: ChatLogStore;
  /** Voice timers and alarms; a host's voice tools act on these. */
  timers?: TimerService;
  /** What each screen shows; a host's screen tools act on these. */
  screens?: ScreenService;
  /** The TV's tools (`tv_*` actions of a screens request). */
  tv?: TvService;
  /** Whether Settings → Experimental features → Screens and TV is on. */
  experimentalScreens?: () => boolean;
}

/**
 * How long the server remembers which host asked for a relayed call.
 * Comfortably longer than the host's own wait on any of these, so the entry
 * outlives the call it belongs to and is only ever dropped as garbage.
 */
const RELAY_ROUTE_TTL_MS = 60_000;

export function registerCrossHostBridge(deps: CrossHostBridgeDeps): () => void {
  const {
    logger,
    hostLink,
    chatRegistry,
    registry,
    activity,
    chatLogStore,
    timers,
    screens,
    tv,
    experimentalScreens,
  } = deps;

  /**
   * requestId → the host that raised a relayed `patch.spawn`, so its
   * answer goes back to the CALLER rather than being looked up from the chat
   * mirror (which can lag a freshly-spawned chat).
   */
  const spawnRoutes = new Map<string, { fromHostId: string; timer: NodeJS.Timeout }>();

  /**
   * requestId → the host that raised a relayed `patch.send_to` /
   * `patch.stop`. One map for both: their
   * requestIds come from independent generators on the host side, so
   * collision would need two coordinators to mint the same random string.
   */
  const relayRoutes = new Map<string, { fromHostId: string; timer: NodeJS.Timeout }>();

  const trackRelay = (requestId: string, fromHostId: string): void => {
    const timer = setTimeout(() => relayRoutes.delete(requestId), RELAY_ROUTE_TTL_MS);
    timer.unref();
    relayRoutes.set(requestId, { fromHostId, timer });
  };

  const takeRelay = (requestId: string): { fromHostId: string } | undefined => {
    const route = relayRoutes.get(requestId);
    if (!route) return undefined;
    clearTimeout(route.timer);
    relayRoutes.delete(requestId);
    return route;
  };

  /**
   * Where does `targetChatId` actually live, and can it be reached right now?
   * The only place that knows is the chat index — `patch_send_to`/`patch_stop`
   * are handed a bare chatId, never a host.
   */
  const resolveTargetHost = (
    targetChatId: string,
  ): { ok: true; hostId: string } | { ok: false; code: ChatErrorCode; message: string } => {
    const owner = chatRegistry.get(targetChatId);
    if (!owner) {
      return { ok: false, code: 'chat_not_found', message: `no such chat: ${targetChatId}` };
    }
    if (!registry.isRegisteredHost(owner.hostId)) {
      return {
        ok: false,
        code: 'host_not_registered',
        message: `the computer that owns chat ${targetChatId} was removed from this account, so it cannot be reached`,
      };
    }
    if (!hostLink.isOnline(owner.hostId)) {
      return {
        ok: false,
        code: 'host_not_registered',
        message: `host ${owner.hostId}, which owns chat ${targetChatId}, is offline`,
      };
    }
    return { ok: true, hostId: owner.hostId };
  };

  const refuse = (
    fromHostId: string,
    chatId: string,
    code: ChatErrorCode,
    message: string,
  ): void => {
    hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
      type: 'chat.error',
      chatId,
      error: { code, message },
      seq: OUT_OF_BAND_SEQ,
    });
  };

  /**
   * Answer a relayed spawn the server itself refused. The caller is BLOCKED on
   * this frame inside its turn, so the refusal has to arrive as the response —
   * a `chat.error` alone would leave it waiting for the full timeout.
   */
  const refuseSpawn = (
    fromHostId: string,
    event: { requestId?: string; sourceChatId: string; hostId: string; folder: string },
    code: 'host_not_registered',
    message: string,
  ): void => {
    refuse(fromHostId, event.sourceChatId, code, message);
    if (event.requestId === undefined) return;
    hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
      type: 'patch.spawn.response',
      requestId: event.requestId,
      sourceChatId: event.sourceChatId,
      hostId: event.hostId,
      folder: event.folder,
      ok: false,
      error: { code, message },
    });
  };

  /**
   * requestId → a `patch.reply.request` whose turn has not ended yet. Checked
   * against the record whenever the target chat's host reports a message, a
   * turn's end or an error; dropped when the asking host goes offline, which
   * fails its own wait.
   */
  const replyWaits = new Map<
    string,
    { fromHostId: string; sourceChatId: string; targetChatId: string; localId: string }
  >();

  /** Answer a reply wait if the record now holds its outcome. */
  const settleReply = (requestId: string): void => {
    const wait = replyWaits.get(requestId);
    if (!wait) return;
    const outcome = replyFromRecord(chatLogStore, wait.targetChatId, wait.localId);
    if (outcome.state === 'waiting') return;
    replyWaits.delete(requestId);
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

  const unsubscribe = hostLink.onEvent((event: WireEvent, fromHostId: string | null) => {
    if (
      replyWaits.size > 0 &&
      (event.type === 'chat.message' ||
        event.type === 'chat.turn_ended' ||
        event.type === 'chat.error')
    ) {
      // Read once every handler has seen the event, so the record holds it.
      const chatId = event.chatId;
      setImmediate(() => {
        for (const [requestId, wait] of replyWaits) {
          if (wait.targetChatId === chatId) settleReply(requestId);
        }
      });
    }

    if (event.type === 'patch.reply.request') {
      if (fromHostId === null) return;
      if (!chatRegistry.get(event.targetChatId)) {
        hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
          type: 'patch.reply.response',
          requestId: event.requestId,
          sourceChatId: event.sourceChatId,
          targetChatId: event.targetChatId,
          ok: false,
          error: { code: 'chat_not_found', message: `no such chat: ${event.targetChatId}` },
        });
        return;
      }
      replyWaits.set(event.requestId, {
        fromHostId,
        sourceChatId: event.sourceChatId,
        targetChatId: event.targetChatId,
        localId: event.localId,
      });
      settleReply(event.requestId);
      return;
    }

    if (event.type === 'patch.spawn') {
      // Its own host: the host already created the chat in-process and this
      // frame is the audit trail. Relaying it back would spawn a second chat.
      if (fromHostId === null || event.hostId === fromHostId) return;
      if (!registry.isRegisteredHost(event.hostId)) {
        logger.warn(
          { from: fromHostId, target: event.hostId },
          'patch.spawn named an unregistered host',
        );
        refuseSpawn(
          fromHostId,
          event,
          'host_not_registered',
          `patch_spawn: no host registered with hostId: ${event.hostId}`,
        );
        return;
      }
      if (!hostLink.isOnline(event.hostId)) {
        logger.warn(
          { from: fromHostId, target: event.hostId },
          'patch.spawn named an offline host',
        );
        refuseSpawn(
          fromHostId,
          event,
          'host_not_registered',
          `patch_spawn: host ${event.hostId} is offline`,
        );
        return;
      }
      logger.info(
        { from: fromHostId, target: event.hostId, folder: event.folder },
        'relaying patch.spawn to another host',
      );
      if (event.requestId !== undefined) {
        // Remember who asked, so the target's answer can be routed home.
        const requestId = event.requestId;
        const timer = setTimeout(() => spawnRoutes.delete(requestId), RELAY_ROUTE_TTL_MS);
        timer.unref();
        spawnRoutes.set(requestId, { fromHostId, timer });
      }
      hostLink.sendTo(event.hostId, BRIDGE_SURFACE_ID, event);
      return;
    }

    if (event.type === 'patch.spawn.response') {
      // The named host's own outcome, on its way back to the host whose
      // agent is still inside the tool call. NO FALLBACK: a response the server
      // cannot route is logged loudly, never dropped in silence — the caller
      // would otherwise sit until its timeout.
      const route = spawnRoutes.get(event.requestId);
      if (!route) {
        logger.warn(
          { requestId: event.requestId, from: fromHostId },
          'patch.spawn.response for a spawn this server did not relay; dropping',
        );
        return;
      }
      clearTimeout(route.timer);
      spawnRoutes.delete(event.requestId);
      logger.info(
        { to: route.fromHostId, target: event.hostId, ok: event.ok },
        'relaying patch.spawn.response back to the calling host',
      );
      hostLink.sendTo(route.fromHostId, BRIDGE_SURFACE_ID, event);
      return;
    }

    if (event.type === 'patch.list_chats.request') {
      if (fromHostId === null) return;
      const scopeQuery: ChatQuery = {
        section:
          event.scope === 'archived'
            ? 'archived'
            : event.scope === 'all'
              ? 'all'
              : event.scope === 'open'
                ? ['active', 'snoozed', 'hidden']
                : 'active',
      };
      const chats = ordered(chatRegistry.list(scopeQuery), scopeQuery).map((c) => ({
        chatId: c.chatId,
        hostId: c.hostId,
        name: c.name,
        preview: c.preview,
        folder: c.folder,
        status: c.status,
        hidden: c.hidden,
        snoozed: chatRegistry.isSnoozed(c),
        job: c.jobId !== null,
        ...(c.chatStatus !== undefined ? { chatStatus: c.chatStatus } : {}),
        pinned: c.pinned,
        pinnedAt: c.pinnedAt,
        lastUpdated: c.lastUpdated,
        statusSummary: c.statusSummary,
      }));
      hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'patch.list_chats.response',
        sourceChatId: event.sourceChatId,
        chatCount: chats.length,
        chats,
      });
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
      void searchChats({ chatRegistry, chatLogStore }, event.query, event.limit)
        .then((answer) =>
          hostLink.sendTo(caller, BRIDGE_SURFACE_ID, {
            type: 'patch.search_chats.response',
            sourceChatId: event.sourceChatId,
            query: event.query,
            ...answer,
          }),
        )
        .catch((err: unknown) => {
          // Unhandled, a failed search exited the server. The caller times out
          // on its own; the reason has to be somewhere findable.
          logger.error({ err, from: caller }, 'patch.search_chats.request could not be answered');
        });
      return;
    }

    if (event.type === 'patch.activity.request') {
      if (fromHostId === null) return;
      const caller = fromHostId;
      void activity
        .query({
          since: event.since,
          until: event.until,
          ...(event.messagesCursor !== undefined ? { messagesCursor: event.messagesCursor } : {}),
          ...(event.includeSessions !== undefined
            ? { includeSessions: event.includeSessions }
            : {}),
          ...(event.sessionsCursor !== undefined ? { sessionsCursor: event.sessionsCursor } : {}),
          ...(event.limit !== undefined ? { limit: event.limit } : {}),
        })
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
      const reads = {
        chatRegistry,
        chatLogStore,
        isHostOnline: (hostId: string) => hostLink.isOnline(hostId),
      };
      const answer = (): void => {
        const outcome =
          event.type === 'patch.peek.request'
            ? peekChat(reads, event.targetChatId, event.limit)
            : chatHistory(reads, event.targetChatId, event.fromSeq, event.limit);
        if (!outcome.ok) {
          logger.warn(
            { from: fromHostId, target: event.targetChatId, code: outcome.error.code },
            `${event.type} named a chat this server does not know`,
          );
        }
        hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
          type:
            event.type === 'patch.peek.request' ? 'patch.peek.response' : 'patch.history.response',
          requestId: event.requestId,
          sourceChatId: event.sourceChatId,
          targetChatId: event.targetChatId,
          ...outcome,
        });
      };
      // The chat's record, and a subagent's parent's, read off the event loop first.
      void chatLogStore
        .warm(event.targetChatId)
        .then(() => {
          const parent = chatLogStore.parentOf(event.targetChatId);
          return parent ? chatLogStore.warm(parent) : undefined;
        })
        .then(answer);
      return;
    }

    if (event.type === 'patch.send_to') {
      // No requestId: a same-host call (or a surface's own direct send),
      // already resolved — see file header § 3. Only a cross-host agent call
      // carries one, and that's the only case this server needs to act on.
      if (fromHostId === null || event.requestId === undefined) return;
      const requestId = event.requestId;
      const owner = chatRegistry.get(event.targetChatId);
      if (owner && registry.isRegisteredHost(owner.hostId) && !hostLink.isOnline(owner.hostId)) {
        // A message to a chat whose host is offline is accepted and held on
        // disk, delivered in order when the host reconnects, exactly as a
        // surface's is (spec/12 § Host-offline UX). It never refuses.
        const hostName = registry.hostLabel(owner.hostId);
        logger.info(
          { from: fromHostId, target: owner.hostId, targetChatId: event.targetChatId },
          'holding patch.send_to for an offline host',
        );
        hostLink.sendTo(owner.hostId, BRIDGE_SURFACE_ID, {
          type: 'chat.input',
          chatId: event.targetChatId,
          message: event.message,
          localId: event.localId,
          origin: 'machine',
        });
        hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
          type: 'patch.send_to.response',
          requestId,
          sourceChatId: event.sourceChatId,
          targetChatId: event.targetChatId,
          ok: true,
          held: { hostName },
        });
        return;
      }
      const resolved = resolveTargetHost(event.targetChatId);
      if (!resolved.ok) {
        logger.warn(
          { from: fromHostId, target: event.targetChatId, code: resolved.code },
          'patch.send_to named a chat this server cannot reach',
        );
        refuse(fromHostId, event.sourceChatId, resolved.code, resolved.message);
        hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
          type: 'patch.send_to.response',
          requestId,
          sourceChatId: event.sourceChatId,
          targetChatId: event.targetChatId,
          ok: false,
          error: { code: resolved.code, message: resolved.message },
        });
        return;
      }
      logger.info(
        { from: fromHostId, target: resolved.hostId, targetChatId: event.targetChatId },
        'relaying patch.send_to to the host that owns the chat',
      );
      trackRelay(requestId, fromHostId);
      hostLink.sendTo(resolved.hostId, BRIDGE_SURFACE_ID, event);
      return;
    }

    if (event.type === 'patch.stop') {
      // No requestId: a same-host stop, audit record only (see § 3).
      if (fromHostId === null || event.requestId === undefined) return;
      const requestId = event.requestId;
      const resolved = resolveTargetHost(event.targetChatId);
      if (!resolved.ok) {
        logger.warn(
          { from: fromHostId, target: event.targetChatId, code: resolved.code },
          'patch.stop named a chat this server cannot reach',
        );
        hostLink.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
          type: 'patch.stop.response',
          requestId,
          sourceChatId: event.sourceChatId,
          targetChatId: event.targetChatId,
          ok: false,
          error: { code: resolved.code, message: resolved.message },
        });
        return;
      }
      logger.info(
        { from: fromHostId, target: resolved.hostId, targetChatId: event.targetChatId },
        'relaying patch.stop to the host that owns the chat',
      );
      trackRelay(requestId, fromHostId);
      hostLink.sendTo(resolved.hostId, BRIDGE_SURFACE_ID, event);
      return;
    }

    if (event.type === 'patch.stop.response') {
      const route = takeRelay(event.requestId);
      if (!route) {
        logger.warn(
          { requestId: event.requestId, from: fromHostId },
          'patch.stop.response for a request this server did not relay; dropping',
        );
        return;
      }
      hostLink.sendTo(route.fromHostId, BRIDGE_SURFACE_ID, event);
      return;
    }

    if (event.type === 'patch.send_to.response') {
      const route = takeRelay(event.requestId);
      if (!route) {
        logger.warn(
          { requestId: event.requestId, from: fromHostId },
          'patch.send_to.response for a request this server did not relay; dropping',
        );
        return;
      }
      hostLink.sendTo(route.fromHostId, BRIDGE_SURFACE_ID, event);
    }
  });

  return () => {
    for (const route of spawnRoutes.values()) clearTimeout(route.timer);
    spawnRoutes.clear();
    for (const route of relayRoutes.values()) clearTimeout(route.timer);
    relayRoutes.clear();
    replyWaits.clear();
    unsubscribeHostStatus();
    unsubscribe();
  };
}
