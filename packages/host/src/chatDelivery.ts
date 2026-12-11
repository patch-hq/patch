// `patch_send_to` and every voice call's `send_to_chat` (spec/03 § Cross-chat
// tools): a message from one chat to another goes through the server, which
// routes it to the owning host, this one included. It lands under the caller's
// `localId`, so its reply can be read from the server's record by that id
// (`patch.reply.request`).

import { randomUUID } from 'node:crypto';
import { formatChatSend } from '@patch/wire';
import type { Daemon } from './chatRunner.js';
import type { RemoteHost, SendToResult } from './link/remoteHost.js';
import { RemoteRelayError } from './remote-relay.js';

export interface ChatDeliveryRequest {
  callerChatId: string;
  chatId: string;
  /** What the caller said; the recipient gets it tagged with who sent it. */
  message: string;
  localId: string;
  voicePrefix?: string;
  /** A visible caller brings the recipient into view; hidden automation does not. */
  revealTarget: boolean;
  /** Armed on the recipient before the message. */
  goal?: string;
  /** The sender was told the target is archived and still wants to wake it. */
  confirmArchived?: boolean;
}

/** Resolves once the chat has the message (queued or started), not when it has answered. Rejects with the server's or the owning host's refusal. */
export type DeliverToChat = (req: ChatDeliveryRequest) => Promise<SendToResult>;

export function createChatDelivery(deps: {
  daemon: Pick<Daemon, 'chatState'>;
  sendToViaServer: RemoteHost['sendToViaServer'];
}): DeliverToChat {
  return (req) => {
    // Names where it came from (`@patch/wire` chat-send): the recipient's agent
    // knows who to answer, and surfaces draw it as a "From <chat>" card.
    const caller = deps.daemon.chatState.get(req.callerChatId);
    return deps.sendToViaServer({
      sourceChatId: req.callerChatId,
      targetChatId: req.chatId,
      message: formatChatSend(req.callerChatId, caller?.name ?? null, req.message),
      localId: req.localId,
      revealTarget: req.revealTarget,
      ...(req.voicePrefix !== undefined ? { voicePrefix: req.voicePrefix } : {}),
      ...(req.goal !== undefined ? { goal: req.goal } : {}),
      ...(req.confirmArchived ? { confirmArchived: true } : {}),
    });
  };
}

export interface SendToRequest {
  callerChatId: string;
  chatId: string;
  message: string;
  voicePrefix?: string;
  goal?: string;
  confirmArchived?: boolean;
  /** The caller's idempotency key; without one, an identical repeat inside the window is a duplicate. */
  localId?: string;
}

export type SendToOutcome = { duplicate: true } | ({ duplicate?: undefined } & SendToResult);

const SEND_TO_DEDUPE_MS = 30_000;

/**
 * `patch_send_to`: the delivery plus what a retried tool call needs. A call without a
 * `localId` gets a fresh one, so a retry (client timeout, transport replay) would reach
 * the recipient again; this remembers what each caller just sent each target and
 * answers an identical repeat inside the window as a duplicate. `admit` runs once the
 * call is known not to be a duplicate and before anything is sent (the rate limit).
 * Throws the server's or the owning host's refusal as a `RemoteRelayError`.
 */
export function createSendTo(deps: { daemon: Pick<Daemon, 'chatState'>; deliver: DeliverToChat }) {
  const { daemon, deliver } = deps;
  const recent = new Map<string, number>();
  // A send whose outcome the caller never learned (the relay timed out, or the link
  // dropped while it waited): the server may well have taken it, so the retry reuses
  // its localId and whoever holds the message dedupes it. A refusal is definite and
  // leaves nothing here.
  const unsettled = new Map<string, { localId: string; at: number }>();
  const prune = (now: number): void => {
    for (const [k, at] of recent) if (now - at >= SEND_TO_DEDUPE_MS) recent.delete(k);
    for (const [k, u] of unsettled) if (now - u.at >= SEND_TO_DEDUPE_MS) unsettled.delete(k);
  };

  return async (req: SendToRequest, admit: () => void): Promise<SendToOutcome> => {
    const { callerChatId, chatId, message, voicePrefix, goal } = req;
    // Only a caller the user can already see brings its target into view: a hidden
    // automation returning a result must not surface every job in the sidebar. An
    // unknown or stale caller id still reveals.
    const revealTarget = daemon.chatState.get(callerChatId)?.hidden !== true;
    const key = JSON.stringify([callerChatId, chatId, voicePrefix ?? '', message, goal ?? '']);
    prune(Date.now());
    const localId = req.localId ?? unsettled.get(key)?.localId ?? randomUUID();
    if (req.localId === undefined && recent.has(key)) return { duplicate: true };
    admit();
    // Claimed before the awaits: the retry this guards against arrives while the first
    // call is in flight. Released on any failure so a retry after an error goes through.
    const claimed = req.localId === undefined;
    if (claimed) recent.set(key, Date.now());
    try {
      return await deliver({
        callerChatId,
        chatId,
        message,
        localId,
        revealTarget,
        ...(voicePrefix !== undefined ? { voicePrefix } : {}),
        ...(goal !== undefined ? { goal } : {}),
        ...(req.confirmArchived ? { confirmArchived: true } : {}),
      });
    } catch (err) {
      if (claimed) recent.delete(key);
      const definite = err instanceof RemoteRelayError && err.code !== 'sdk_error';
      if (claimed && !definite) unsettled.set(key, { localId, at: Date.now() });
      else unsettled.delete(key);
      throw err;
    }
  };
}
