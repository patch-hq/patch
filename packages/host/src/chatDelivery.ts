// Delivering a message from one chat to another (spec/03 § Cross-chat tools):
// the one implementation behind `patch_send_to` and every voice call's
// `send_to_chat`. A chat on this host takes it in-process; any other is reached
// through the server, which relays to the host that owns it. Either way the
// message lands under the caller's `localId`, so its reply can be read from
// the server's record by that id (`patch.reply.request`).

import { randomUUID } from 'node:crypto';
import { formatChatSend, isReservedSpecialThread, type WireEvent } from '@patch/wire';
import { type Daemon } from './chatRunner.js';
import { ChatNotFoundError } from './chat/errors.js';
import { RemoteRelayError } from './remote-relay.js';

export interface ChatDeliveryDeps {
  daemon: { admission: Pick<Daemon['admission'], 'submitInput'>; chatState: Daemon['chatState'] };
  /**
   * Whether this host runs the Manager. When it does not, its copy of a
   * reserved thread is stale and the message goes to the host that does.
   * Unset: no special case.
   */
  runsManager?: () => boolean;
  /** Relays to the owning host; resolves once that host has the message. Unset: no server. */
  sendToRemoteChat?: (req: {
    sourceChatId: string;
    targetChatId: string;
    message: string;
    localId: string;
    voicePrefix?: string;
    revealTarget: boolean;
  }) => Promise<{ hostName: string } | undefined>;
  /** The audit record of a delivery made here. */
  emitWire?: (event: WireEvent) => void;
}

export interface ChatDeliveryRequest {
  callerChatId: string;
  chatId: string;
  /** What the caller said; the recipient gets it tagged with who sent it. */
  message: string;
  localId: string;
  voicePrefix?: string;
  /** A visible caller brings the recipient into view; hidden automation does not. */
  revealTarget: boolean;
}

/** `held` names the offline host the message waits for; absent: the chat has it. */
export type DeliverToChat = (req: ChatDeliveryRequest) => Promise<{ held?: { hostName: string } }>;

/**
 * Resolves once the chat has the message (queued or started), not when it has
 * answered. Rejects with `ChatNotFoundError` for a chat no host has when there
 * is no server to ask, and with the relay's error when the server or the owning
 * host refused it.
 */
export function createChatDelivery(deps: ChatDeliveryDeps): DeliverToChat {
  const isForeignSpecialThread = (chatId: string): boolean =>
    deps.runsManager !== undefined && !deps.runsManager() && isReservedSpecialThread(chatId);
  return async (req) => {
    const caller = deps.daemon.chatState.get(req.callerChatId);
    // Names where it came from (`@patch/wire` chat-send): the recipient's agent
    // knows who to answer, and surfaces draw it as a "From <chat>" card.
    const delivered = formatChatSend(req.callerChatId, caller?.name ?? null, req.message);
    try {
      if (isForeignSpecialThread(req.chatId)) throw new ChatNotFoundError(req.chatId);
      await deps.daemon.admission.submitInput({
        chatId: req.chatId,
        message: delivered,
        localId: req.localId,
        ...(req.voicePrefix !== undefined ? { voicePrefix: req.voicePrefix } : {}),
        // spec/09 § Whose turn it was: the destination of a send is an agent,
        // not a human. A chat that needs the user's attention asks with patch_notify.
        origin: 'machine',
        fromAgent: req.revealTarget,
      });
    } catch (err) {
      if (!(err instanceof ChatNotFoundError) || !deps.sendToRemoteChat) throw err;
      const held = await deps.sendToRemoteChat({
        sourceChatId: req.callerChatId,
        targetChatId: req.chatId,
        message: delivered,
        localId: req.localId,
        revealTarget: req.revealTarget,
        ...(req.voicePrefix !== undefined ? { voicePrefix: req.voicePrefix } : {}),
      });
      return held ? { held } : {};
    }
    deps.emitWire?.({
      type: 'patch.send_to',
      sourceChatId: req.callerChatId,
      targetChatId: req.chatId,
      message: req.message,
      localId: req.localId,
      revealTarget: req.revealTarget,
    });
    return {};
  };
}

/** The target was archived, which the user does on purpose; the sender must ask before waking it. */
export class TargetArchivedError extends Error {
  constructor(readonly chatId: string) {
    super(`chat ${chatId} is archived`);
    this.name = 'TargetArchivedError';
  }
}

/** A goal was asked for on a chat that is not on this host. */
export class GoalNotLocalError extends Error {
  constructor(readonly chatId: string) {
    super(`a goal can only be set on a chat on this host: ${chatId}`);
    this.name = 'GoalNotLocalError';
  }
}

export interface SendToRequest {
  callerChatId: string;
  chatId: string;
  message: string;
  voicePrefix?: string;
  /** Armed on the recipient before the message; local recipients only. */
  goal?: string;
  /** The sender was told the target is archived and still wants to wake it. */
  confirmArchived?: boolean;
  /** The caller's idempotency key; without one, an identical repeat inside the window is a duplicate. */
  localId?: string;
}

export type SendToOutcome =
  | { duplicate: true }
  | {
      duplicate?: undefined;
      queued: boolean;
      targetWasArchived: boolean;
      held?: { hostName: string };
    };

const SEND_TO_DEDUPE_MS = 30_000;

/**
 * `patch_send_to`: the delivery plus what a retried tool call needs. A call without a
 * `localId` gets a fresh one, so a retry (client timeout, transport replay) would reach
 * the recipient again; this remembers what each caller just sent each target and
 * answers an identical repeat inside the window as a duplicate. `admit` runs once the
 * call is known not to be a duplicate and before anything is sent (the rate limit).
 * Throws `TargetArchivedError`, `GoalNotLocalError`, `ChatNotFoundError`, or the relay's error.
 */
export function createSendTo(deps: {
  daemon: Pick<Daemon, 'chatState' | 'goals' | 'stateEvent'>;
  runsManager: () => boolean;
  deliver: DeliverToChat;
}) {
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
    // A message wakes the chat, so an archived target is refused before anything is
    // sent, goal set or dedupe claimed. Local targets only: another host's archive
    // state is not known here.
    if (daemon.chatState.get(chatId)?.status === 'archived' && !req.confirmArchived) {
      throw new TargetArchivedError(chatId);
    }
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
      if (goal !== undefined) {
        if (!deps.runsManager() && isReservedSpecialThread(chatId))
          throw new GoalNotLocalError(chatId);
        await daemon.goals.setProse(chatId, goal).catch((err: unknown) => {
          throw err instanceof ChatNotFoundError ? new GoalNotLocalError(chatId) : err;
        });
      }
      // Read before the send: delivering un-archives the target.
      const targetWasArchived = daemon.chatState.get(chatId)?.status === 'archived';
      // A busy chat never refuses a message: it waits behind the running turn.
      const activity = daemon.stateEvent.activity(chatId);
      const queued = activity !== null && activity !== 'idle' && activity !== 'errored';
      // Accepted, not finished: the sender is inside its own turn and must not wait out the target's.
      const { held } = await deliver({
        callerChatId,
        chatId,
        message,
        localId,
        revealTarget,
        ...(voicePrefix !== undefined ? { voicePrefix } : {}),
      });
      return { queued, targetWasArchived, ...(held ? { held } : {}) };
    } catch (err) {
      if (claimed) recent.delete(key);
      const definite =
        err instanceof ChatNotFoundError ||
        err instanceof GoalNotLocalError ||
        (err instanceof RemoteRelayError && err.code !== 'sdk_error');
      if (claimed && !definite) unsettled.set(key, { localId, at: Date.now() });
      else unsettled.delete(key);
      throw err;
    }
  };
}
