import type { FastifyInstance } from 'fastify';
import type { WireEvent } from '@patch/wire';
import { ChatNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import {
  GoalNotLocalError,
  TargetArchivedError,
  createChatDelivery,
  createSendTo,
} from '../chatDelivery.js';
import { createChatCommands } from '../link/chatCommands.js';
import { RemoteRelayError } from '../remote-relay.js';
import { stopOrRefuse } from './chats.js';
import { sendBack, sendTo, stop } from './contract/index.js';
import { Refusal, parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';
import { registerCrossChatReads } from './crossChatReads.js';
import { registerSpawnTool } from './spawn.js';

export interface CrossChatDeps {
  daemon: Daemon;
  emitWire: (event: WireEvent) => void;
  /** Whether this host runs the Manager; when it does not, a local copy of a reserved special thread is stale and send_to / stop relay to the host that does. */
  runsManager: () => boolean;
  /** Is another host linked right now? A call naming an offline host fails within the turn (spec/03 § Cross-chat tools). */
  isHostOnline: (hostId: string) => boolean;
  /**
   * Spawn a chat on ANOTHER host: resolves with that host's own `patch.spawn.response`
   * (spec/03 § Cross-chat tools). Rejects with a `RemoteSpawnError` when the target
   * refused or never answered.
   */
  spawnOnRemoteHost: (req: {
    host: string;
    sourceChatId: string;
    folder: string;
    model?: string;
    prompt?: string;
    preferredAccountId?: string;
  }) => Promise<{ chatId?: string }>;
  /** The accounts this host holds for the backend a model runs on, so `account` on a spawn can be a label. */
  heldAccounts: (model: string | undefined) => Array<{ id: string; label: string }>;
  /** `patch_send_to` to a chat on another host; resolves once the OWNING host has acknowledged the message was queued into its chat. */
  sendToRemoteChat: (req: {
    sourceChatId: string;
    targetChatId: string;
    message: string;
    /** The id the message is delivered under, so its reply can be found by it. */
    localId: string;
    voicePrefix?: string;
    /** A visible caller brings the recipient into view; hidden automation does not. */
    revealTarget: boolean;
  }) => Promise<{ hostName: string } | undefined>;
  /** `patch_stop` to a chat on another host: resolves once the OWNING host has stopped it, rejects with its real error otherwise. */
  stopRemoteChat: (req: { sourceChatId: string; targetChatId: string }) => Promise<void>;
  /** `patch_peek`: the server's answer from its own record and chat status, for a chat on any host. Rejects with a `RemoteRelayError`. */
  peekFromServer: (req: {
    sourceChatId: string;
    targetChatId: string;
    limit?: number;
  }) => Promise<{ chat_state: unknown; events: unknown[]; truncated: boolean; pending: unknown[] }>;
  /** `patch_history`'s sibling to `peekFromServer`. */
  historyFromServer: (req: {
    sourceChatId: string;
    targetChatId: string;
    fromSeq?: number;
    limit?: number;
  }) => Promise<{ events: WireEvent[]; pending: WireEvent[]; nextFromSeq?: number }>;
  /** The account-wide chat list, each entry naming the host it lives on; only the server sees every host's chats. */
  listAccountChats: (
    sourceChatId: string,
    scope?: 'archived' | 'all' | 'open',
  ) => Promise<Array<{ chatId: string; hostId: string } & Record<string, unknown>>>;
  /** `patch_search_chats`: search every chat on the account, answered by the server from its chat index and record. */
  searchAccountChats: (
    sourceChatId: string,
    query: string,
    limit?: number,
  ) => Promise<{
    results: unknown[];
    truncated: boolean;
    chatsWithoutLog: number;
  }>;
  /** `patch_host_log`: the last lines of a host's daemon log, read by the server; the host is named or found as a chat's owner. */
  getHostLog: (
    sourceChatId: string,
    target: { host: string } | { chatId: string },
    lines?: number,
  ) => Promise<{ hostId: string; path: string; lines: string[] }>;
  /** `patch_activity` (spec/06 § Cross-chat toolset): the user's own messages for `[since, until]`, gathered server-side from every host's chat logs. */
  getActivity: (
    sourceChatId: string,
    since: number,
    until: number,
    messagesCursor?: number,
    limit?: number,
    includeSessions?: boolean,
    sessionsCursor?: number,
  ) => Promise<{
    messages: unknown[];
    messagesTruncated: boolean;
    nextMessagesCursor?: number;
    /** Present only when sessions were asked for. */
    chatSessions?: unknown[];
    sessionsTruncated?: boolean;
    nextSessionsCursor?: number;
  }>;
}

/** A send that failed, as the answer the agent gets; a relay's own code is kept. */
function sendToFailure(err: unknown, chatId: string): Refusal {
  if (err instanceof TargetArchivedError) {
    return refuse(
      409,
      'target_archived',
      `patch_send_to: chat ${chatId} was archived, which the user does this on purpose, and a message would start it running again. Nothing was sent. Ask the user whether to wake it; if they say yes, resend with confirmArchived: true.`,
    );
  }
  if (err instanceof GoalNotLocalError) {
    return refuse(
      400,
      'goal_remote_unsupported',
      `patch_send_to: chat ${chatId} is not on this host, and a goal can only be set on a chat here. Nothing was sent.`,
    );
  }
  if (err instanceof ChatNotFoundError) return refuse(404, 'chat_not_found', err);
  if (err instanceof RemoteRelayError) {
    return refuse(err.code === 'chat_not_found' ? 404 : 502, err.code, err);
  }
  return refuse(500, 'sdk_error', err);
}

/** A stop that failed for the caller: no chat is a 404, anything else a 500. */
function stopFailure(err: unknown): Refusal {
  const notFound =
    err instanceof ChatNotFoundError ||
    (err instanceof RemoteRelayError && err.code === 'chat_not_found');
  return refuse(notFound ? 404 : 500, notFound ? 'chat_not_found' : 'sdk_error', err);
}

export function registerCrossChat(app: FastifyInstance, kit: RouteKit, deps: CrossChatDeps): void {
  const { daemon, emitWire } = deps;
  const { limit } = kit;
  const chats = createChatCommands(daemon, app.log);
  // The delivery is shared with the Manager call's send_to_chat.
  const sendToChat = createSendTo({
    daemon,
    runsManager: deps.runsManager,
    deliver: createChatDelivery({
      daemon,
      runsManager: deps.runsManager,
      sendToRemoteChat: deps.sendToRemoteChat,
      emitWire,
    }),
  });

  registerCrossChatReads(app, kit, deps);
  registerSpawnTool(app, kit, deps);

  // patch_send_to.
  kit.route(app, sendTo, async ({ body }) => {
    const { chatId, callerChatId } = body;
    let outcome: Awaited<ReturnType<typeof sendToChat>>;
    try {
      outcome = await sendToChat(body, () => limit(`send_to:${callerChatId}`));
    } catch (err) {
      throw err instanceof Refusal ? err : sendToFailure(err, chatId);
    }
    if (outcome.duplicate) return { ok: true, queued: true, duplicate: true };
    if (outcome.targetWasArchived) {
      return {
        ok: true,
        queued: outcome.queued,
        targetWasArchived: true,
        note: 'The target chat was archived. The message un-archived it and it is running again.',
      };
    }
    return outcome.held
      ? {
          ok: true,
          queued: true,
          note: `The computer that chat ${chatId} lives on is offline. The message is held and the chat will get it, in order, when the computer is back.`,
        }
      : { ok: true, queued: outcome.queued };
  });

  // patch_send_back.
  kit.route(app, sendBack, async ({ body: { chatId, branchId } }) => {
    try {
      const result = await daemon.branches.sendBackToParent(chatId, branchId);
      if (!result.ok) throw refuse(409, 'refused', result.error);
      return { ok: true };
    } catch (err) {
      if (err instanceof Refusal) throw err;
      throw err instanceof ChatNotFoundError
        ? refuse(404, 'chat_not_found', err)
        : refuse(500, 'sdk_error', err);
    }
  });

  // patch_stop.
  kit.route(app, stop, async ({ params, req }) => {
    const { id } = parse(stop.params, params);
    const body = req.body as { callerChatId?: unknown } | undefined;
    const callerChatId = typeof body?.callerChatId === 'string' ? body.callerChatId : undefined;
    limit(`stop:${callerChatId ?? 'anonymous'}`);
    try {
      if (!daemon.chatState.has(id)) {
        // The owner's refusal, or its silence, comes back as the error: no fallback.
        if (!callerChatId) throw new ChatNotFoundError(id);
        await deps.stopRemoteChat({ sourceChatId: callerChatId, targetChatId: id });
        return { ok: true };
      }
      await stopOrRefuse(chats, id);
      if (callerChatId) {
        emitWire({ type: 'patch.stop', sourceChatId: callerChatId, targetChatId: id });
      }
      return { ok: true };
    } catch (err) {
      throw err instanceof Refusal ? err : stopFailure(err);
    }
  });
}
