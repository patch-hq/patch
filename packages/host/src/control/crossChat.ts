import type { FastifyInstance } from 'fastify';
import type { WireEvent } from '@patch/wire';
import { ChatNotFoundError } from '../chat/errors.js';
import type { Daemon } from '../chatRunner.js';
import { createChatDelivery, createSendTo } from '../chatDelivery.js';
import type { RemoteHost } from '../link/remoteHost.js';
import type { Asking } from '../permission/asking.js';
import type { ActivityWindow } from '../serverAsk.js';
import { RemoteRelayError } from '../remote-relay.js';
import { sendBack, sendTo, snooze, stop } from '@patch/wire/control';
import { callerChat, callerId } from './caller.js';
import { Refusal, parse, refuse, relayFailure } from './errors.js';
import { open, serverDecides, type RouteKit } from './kit.js';
import { registerCrossChatReads } from './crossChatReads.js';
import { registerSpawnTool } from './spawn.js';

export interface CrossChatDeps {
  daemon: Daemon;
  /** The accounts this host holds for the backend a model runs on, so `account` on a spawn can be a label. */
  heldAccounts: (model: string | undefined) => Array<{ id: string; label: string }>;
  /** Spawn, send and stop reach every chat, this host's own included, through the server. */
  spawnViaServer: RemoteHost['spawnViaServer'];
  sendToViaServer: RemoteHost['sendToViaServer'];
  stopViaServer: RemoteHost['stopViaServer'];
  snoozeViaServer: RemoteHost['snoozeViaServer'];
  /** `patch_peek`: the server's answer from its own record and chat status, for a chat on any host. Rejects with a `RemoteRelayError`. */
  peekFromServer: (
    req: { sourceChatId: string; targetChatId: string; limit?: number },
    asking: Asking,
  ) => Promise<{ chat_state: unknown; events: unknown[]; truncated: boolean; pending: unknown[] }>;
  /** `patch_history`'s sibling to `peekFromServer`. */
  historyFromServer: (
    req: { sourceChatId: string; targetChatId: string; fromSeq?: number; limit?: number },
    asking: Asking,
  ) => Promise<{ events: WireEvent[]; pending: WireEvent[]; nextFromSeq?: number }>;
  /** The account-wide chat list, each entry naming the host it lives on; only the server sees every host's chats. Without `asking`, what the chat is shown with nobody asked. */
  listAccountChats: (
    sourceChatId: string,
    scope?: 'archived' | 'all' | 'open',
    asking?: Asking,
  ) => Promise<Array<{ chatId: string; hostId: string } & Record<string, unknown>>>;
  /** `patch_search_chats`: search every chat on the account, answered by the server from its chat index and record. */
  searchAccountChats: (
    sourceChatId: string,
    query: string,
    limit: number | undefined,
    asking: Asking,
  ) => Promise<{
    results: unknown[];
    truncated: boolean;
    chatsWithoutLog: number;
  }>;
  /** `patch_host_log`: the last lines of a host's daemon log, read by the server; the host is named or found as a chat's owner. */
  getHostLog: (
    sourceChatId: string,
    target: { host: string } | { chatId: string },
    lines: number | undefined,
    asking: Asking,
  ) => Promise<{ hostId: string; path: string; lines: string[] }>;
  /** `patch_activity` (spec/06 § Cross-chat toolset): the user's own messages for `[since, until]`, gathered server-side from every host's chat logs. */
  getActivity: (
    sourceChatId: string,
    window: ActivityWindow,
    asking: Asking,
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

/** A send, stop or snooze the server or the owning host refused, as the answer the agent gets; the relay's own code is kept. */
function relayRefusal(err: unknown, chatId: string): Refusal {
  if (err instanceof RemoteRelayError && err.code === 'target_archived') {
    return refuse(
      409,
      'target_archived',
      `patch_send_to: chat ${chatId} was archived, which the user does on purpose, and a message would start it running again. Nothing was sent. Ask the user whether to wake it; if they say yes, resend with confirmArchived: true.`,
    );
  }
  return relayFailure(err);
}

export function registerCrossChat(app: FastifyInstance, kit: RouteKit, deps: CrossChatDeps): void {
  const { daemon } = deps;
  const { limit } = kit;
  const sendToChat = createSendTo({
    daemon,
    deliver: createChatDelivery({ sendToViaServer: deps.sendToViaServer }),
  });

  registerCrossChatReads(app, kit, deps);
  registerSpawnTool(app, kit, deps);

  // patch_send_to.
  kit.route(
    app,
    sendTo,
    serverDecides(async ({ body, req, attempt }) => {
      const { chatId } = body;
      const callerChatId = callerChat(req);
      let outcome: Awaited<ReturnType<typeof sendToChat>>;
      try {
        let admitted = false;
        const admit = (): void => {
          if (!admitted) limit(`send_to:${callerChatId}`);
          admitted = true;
        };
        outcome = await attempt((asking) => sendToChat({ ...body, callerChatId }, asking, admit));
      } catch (err) {
        throw relayRefusal(err, chatId);
      }
      if (outcome.duplicate) return { ok: true, queued: true, duplicate: true };
      const targetChatName = daemon.chatState.get(chatId)?.name ?? undefined;
      const named = targetChatName !== undefined ? { targetChatName } : {};
      if (outcome.targetWasArchived) {
        return {
          ok: true,
          queued: outcome.queued,
          ...named,
          targetWasArchived: true,
          note: 'The target chat was archived. The message un-archived it and it is running again.',
        };
      }
      return outcome.held
        ? {
            ok: true,
            queued: true,
            ...named,
            note: `The computer that chat ${targetChatName ?? chatId} lives on is offline. The message is held and the chat will get it, in order, when the computer is back.`,
          }
        : { ok: true, queued: outcome.queued, ...named };
    }),
  );

  // patch_send_back.
  kit.route(
    app,
    sendBack,
    open(async ({ body: { branchId }, req }) => {
      try {
        const result = await daemon.branches.sendBackToParent(callerChat(req), branchId);
        if (!result.ok) throw refuse(409, 'refused', result.error);
        return { ok: true };
      } catch (err) {
        if (err instanceof Refusal) throw err;
        throw err instanceof ChatNotFoundError
          ? refuse(404, 'chat_not_found', err)
          : refuse(500, 'sdk_error', err);
      }
    }),
  );

  // patch_stop.
  kit.route(
    app,
    stop,
    serverDecides(async ({ params, req, attempt }) => {
      const { id } = parse(stop.params, params);
      const sourceChatId = callerId(req);
      limit(`stop:${sourceChatId}`);
      try {
        await attempt((asking) => deps.stopViaServer({ sourceChatId, targetChatId: id }, asking));
        return { ok: true };
      } catch (err) {
        throw relayRefusal(err, id);
      }
    }),
  );

  // patch_snooze.
  kit.route(
    app,
    snooze,
    serverDecides(async ({ params, body, req, attempt }) => {
      const { id } = parse(snooze.params, params);
      const sourceChatId = callerChat(req);
      limit(`snooze:${sourceChatId}`);
      try {
        const snoozedUntil = body.until === null ? null : Date.parse(body.until);
        await attempt((asking) =>
          deps.snoozeViaServer({ sourceChatId, targetChatId: id, snoozedUntil }, asking),
        );
        return { ok: true };
      } catch (err) {
        throw relayRefusal(err, id);
      }
    }),
  );
}
