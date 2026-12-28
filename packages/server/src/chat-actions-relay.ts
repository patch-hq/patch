// The one route for acting on a chat: `patch_send_to`, `patch_stop`, `patch_snooze` and
// `patch_spawn` (spec/03 § Cross-chat tools). A host never acts on a chat itself,
// even its own: it sends the frame here, the server finds the owning host (which
// may be the caller's own), forwards it and returns that host's answer.
//
// The server owns the facts a caller cannot know: which host owns a chat, whether
// it is archived, and whether its host is away. The owning host owns execution.

import type { RefuseAway } from './host-away-refusal.js';
import type { Logger } from 'pino';
import {
  HOST_CALLER_ID,
  type ChatErrorCode,
  type PatchSendToEvent,
  type PatchSendToResponseEvent,
  type PatchSnoozeEvent,
  DISABLED_TOOLS_PROTOCOL,
  type PatchSpawnEvent,
  type PatchStopEvent,
  type WireEvent,
} from '@patch/wire';
import type { ChatState } from './chat-state.js';
import type { HostLink } from './host-link.js';
import { RESTRICTING_PROTOCOL } from './jobs/outside-access.js';
import { switchOff, type ReachGate } from './reach-gate.js';
import type { Registry } from './registry.js';

/** Surface id used for server-originated frames on the host link. */
export const BRIDGE_SURFACE_ID = 'cross-host-bridge';

/** How long the server remembers which host asked, comfortably longer than any host's own wait. */
const RELAY_ROUTE_TTL_MS = 60_000;

export interface ChatActionRelayDeps {
  logger: Logger;
  hostLink: HostLink;
  chatState: Pick<ChatState, 'open'>;
  registry: Registry;
  gate: ReachGate;
  refuseAway: RefuseAway;
}

interface Route {
  fromHostId: string;
  /** Set on a send that woke an archived chat; stated back to the caller by the server. */
  targetWasArchived: boolean;
  timer: NodeJS.Timeout;
}

type Refusal = { code: ChatErrorCode; message: string };

export function registerChatActionRelay(deps: ChatActionRelayDeps): () => void {
  const { logger, hostLink, chatState, registry, gate, refuseAway } = deps;

  /** requestId → who is waiting. Request ids are minted per tool by each host, with their own prefix. */
  const routes = new Map<string, Route>();

  const track = (requestId: string, fromHostId: string, targetWasArchived = false): void => {
    const timer = setTimeout(() => routes.delete(requestId), RELAY_ROUTE_TTL_MS);
    timer.unref();
    routes.set(requestId, { fromHostId, targetWasArchived, timer });
  };

  const take = (requestId: string): Route | undefined => {
    const route = routes.get(requestId);
    if (!route) return undefined;
    clearTimeout(route.timer);
    routes.delete(requestId);
    return route;
  };

  /** The host that owns a chat: the one its row names. */
  const ownerOf = async (chatId: string): Promise<string | null> =>
    (await chatState.open(chatId))?.hostId ?? null;

  const notFound = (chatId: string): Refusal => ({
    code: 'chat_not_found',
    message: `no such chat: ${chatId}`,
  });

  const notYours = (chatId: string): Refusal => ({
    code: 'forbidden',
    message: `chat ${chatId} is not on the computer that asked to send from it. Nothing was sent.`,
  });

  const tooOld = (hostId: string): Refusal => ({
    code: 'capability_unsupported',
    message: `${registry.hostLabel(hostId)} is too old to restrict a chat started by a restricted one. Update it. Nothing was started.`,
  });

  const keepsNoTools = (hostId: string): Refusal => ({
    code: 'capability_unsupported',
    message: `${registry.hostLabel(hostId)} is too old to keep this chat's switched-off tools off in a chat it starts there. Update it. Nothing was started.`,
  });

  /** Whether the host is known to be new enough to start a chat with tools switched off. */
  const keepsToolsOff = (hostId: string): boolean =>
    (hostLink.protocolOf(hostId) ?? 0) >= DISABLED_TOOLS_PROTOCOL;

  /** Whether the host is known to be new enough to restrict what it is handed. */
  const restricts = (hostId: string): boolean => {
    const protocol = hostLink.protocolOf(hostId);
    return protocol !== undefined && protocol >= RESTRICTING_PROTOCOL;
  };

  const removed = (hostId: string, subject: string): Refusal | undefined =>
    registry.isRegisteredHost(hostId)
      ? undefined
      : {
          code: 'host_not_registered',
          message: `${subject} was removed from this account`,
        };

  const reach = (hostId: string, subject: string): Refusal | undefined =>
    removed(hostId, subject) ??
    (hostLink.isOnline(hostId)
      ? undefined
      : { code: 'host_not_registered', message: refuseAway(hostId).message });

  const answer = (toHostId: string, frame: WireEvent): void => {
    hostLink.sendTo(toHostId, BRIDGE_SURFACE_ID, frame);
  };

  const forward = (
    event: PatchSendToEvent | PatchStopEvent | PatchSnoozeEvent | PatchSpawnEvent,
    fromHostId: string,
    toHostId: string,
    targetWasArchived = false,
  ): void => {
    logger.info(
      { type: event.type, from: fromHostId, to: toHostId },
      'relaying to the owning host',
    );
    track(event.requestId, fromHostId, targetWasArchived);
    answer(toHostId, event);
  };

  const sendTo = async (event: PatchSendToEvent, fromHostId: string): Promise<void> => {
    const respond = (outcome: Partial<PatchSendToResponseEvent>): void =>
      answer(fromHostId, {
        type: 'patch.send_to.response',
        requestId: event.requestId,
        sourceChatId: event.sourceChatId,
        targetChatId: event.targetChatId,
        ok: true,
        ...outcome,
      });
    const refuse = ({ code, message }: Refusal): void => {
      logger.warn({ from: fromHostId, target: event.targetChatId, code }, 'patch.send_to refused');
      respond({ ok: false, error: { code, message } });
    };

    // Who sent it is stated here, from this server's record of the chat the asking host owns:
    // nothing the host wrote says so.
    const sender = await chatState.open(event.sourceChatId);
    if (sender?.hostId !== fromHostId) {
      refuse(notYours(event.sourceChatId));
      return;
    }
    const source = {
      kind: 'chat' as const,
      chatId: event.sourceChatId,
      title: sender.name,
    };
    const ownerId = await ownerOf(event.targetChatId);
    if (ownerId === null) {
      refuse(notFound(event.targetChatId));
      return;
    }
    if (!(await gate.mayReach(event.sourceChatId, fromHostId, event.targetChatId)))
      return refuse(switchOff('patch_send_to'));
    // A message wakes an archived chat, which the user does on purpose, so the sender must ask first.
    const targetWasArchived = (await chatState.open(event.targetChatId))?.status === 'archived';
    if (targetWasArchived && event.confirmArchived !== true) {
      refuse({
        code: 'target_archived',
        message: `chat ${event.targetChatId} was archived, which the user does on purpose, and a message would start it running again. Nothing was sent.`,
      });
      return;
    }
    const gone = removed(ownerId, `the computer chat ${event.targetChatId} is on`);
    if (gone) {
      refuse(gone);
      return;
    }
    if (!hostLink.isOnline(ownerId)) {
      // Held on disk and delivered in order when the host returns, as a surface's message is
      // (spec/12 § Host-offline UX): a send never refuses for an absent host.
      hostLink.sendTo(ownerId, BRIDGE_SURFACE_ID, {
        type: 'chat.input',
        chatId: event.targetChatId,
        message: event.message,
        localId: event.localId,
        origin: 'machine',
        source,
        ...(event.voicePrefix !== undefined ? { voicePrefix: event.voicePrefix } : {}),
        ...(event.revealTarget ? { reveal: true } : {}),
        ...(event.goal !== undefined ? { goal: event.goal } : {}),
        ...(event.restricted ? { restricted: true as const } : {}),
      });
      respond({ queued: true, targetWasArchived, held: { hostName: registry.hostLabel(ownerId) } });
      return;
    }
    if (event.restricted && !restricts(ownerId)) {
      refuse({
        code: 'capability_unsupported',
        message: `${registry.hostLabel(ownerId)} is too old to restrict a message from a restricted chat. Update it. Nothing was sent.`,
      });
      return;
    }
    forward({ ...event, source }, fromHostId, ownerId, targetWasArchived);
  };

  const stop = async (event: PatchStopEvent, fromHostId: string): Promise<void> => {
    const deny = (error: Refusal): void =>
      answer(fromHostId, {
        type: 'patch.stop.response',
        requestId: event.requestId,
        sourceChatId: event.sourceChatId,
        targetChatId: event.targetChatId,
        ok: false,
        error,
      });
    const ownerId = await ownerOf(event.targetChatId);
    if (ownerId === null) return deny(notFound(event.targetChatId));
    if (!(await gate.mayReach(event.sourceChatId, fromHostId, event.targetChatId)))
      return deny(switchOff('patch_stop'));
    const refusal = reach(ownerId, `the computer chat ${event.targetChatId} is on`);
    if (refusal) return deny(refusal);
    forward(event, fromHostId, ownerId);
  };

  const snooze = async (event: PatchSnoozeEvent, fromHostId: string): Promise<void> => {
    const deny = (error: Refusal): void =>
      answer(fromHostId, {
        type: 'patch.snooze.response',
        requestId: event.requestId,
        sourceChatId: event.sourceChatId,
        targetChatId: event.targetChatId,
        ok: false,
        error,
      });
    const ownerId = await ownerOf(event.targetChatId);
    if (ownerId === null) return deny(notFound(event.targetChatId));
    if (!(await gate.mayReach(event.sourceChatId, fromHostId, event.targetChatId)))
      return deny(switchOff('patch_snooze'));
    const refusal = reach(ownerId, `the computer chat ${event.targetChatId} is on`);
    if (refusal) return deny(refusal);
    forward(event, fromHostId, ownerId);
  };

  const spawn = async (event: PatchSpawnEvent, fromHostId: string): Promise<void> => {
    // `sourceChatId` is `cli` for a spawn no chat asked for, which names no sender.
    const sender = await chatState.open(event.sourceChatId);
    const refusal =
      (sender !== undefined && sender.hostId !== fromHostId
        ? notYours(event.sourceChatId)
        : undefined) ??
      (event.sourceChatId !== HOST_CALLER_ID && event.hostId !== fromHostId && !gate.switchOn()
        ? switchOff('patch_spawn on another computer')
        : undefined) ??
      reach(event.hostId, `computer ${event.hostId}`) ??
      (event.restricted && !restricts(event.hostId) ? tooOld(event.hostId) : undefined) ??
      ((event.disabledTools?.length ?? 0) > 0 && !keepsToolsOff(event.hostId)
        ? keepsNoTools(event.hostId)
        : undefined);
    if (refusal) {
      logger.warn(
        { from: fromHostId, target: event.hostId, code: refusal.code },
        'patch.spawn refused',
      );
      answer(fromHostId, {
        type: 'patch.spawn.response',
        requestId: event.requestId,
        sourceChatId: event.sourceChatId,
        hostId: event.hostId,
        folder: event.folder,
        ok: false,
        error: refusal,
      });
      return;
    }
    const { source: _claimed, ...asked } = event;
    forward(
      sender === undefined
        ? asked
        : { ...asked, source: { kind: 'chat', chatId: event.sourceChatId, title: sender.name } },
      fromHostId,
      event.hostId,
    );
  };

  /** An owning host's answer, on its way back to the host whose agent is waiting inside the tool call. */
  const relayBack = (
    event: Extract<
      WireEvent,
      {
        type:
          | 'patch.send_to.response'
          | 'patch.stop.response'
          | 'patch.snooze.response'
          | 'patch.spawn.response';
      }
    >,
    fromHostId: string | null,
  ): void => {
    const route = take(event.requestId);
    if (!route) {
      logger.warn(
        { type: event.type, requestId: event.requestId, from: fromHostId },
        'answer for a request this server did not relay; dropping',
      );
      return;
    }
    answer(
      route.fromHostId,
      event.type === 'patch.send_to.response' && route.targetWasArchived
        ? { ...event, targetWasArchived: true }
        : event,
    );
  };

  const unsubscribe = hostLink.onEvent((event, fromHostId) => {
    switch (event.type) {
      case 'patch.send_to':
        return fromHostId === null ? undefined : sendTo(event, fromHostId);
      case 'patch.stop':
        return fromHostId === null ? undefined : stop(event, fromHostId);
      case 'patch.snooze':
        return fromHostId === null ? undefined : snooze(event, fromHostId);
      case 'patch.spawn':
        return fromHostId === null ? undefined : spawn(event, fromHostId);
      case 'patch.send_to.response':
      case 'patch.stop.response':
      case 'patch.snooze.response':
      case 'patch.spawn.response':
        relayBack(event, fromHostId);
        return;
    }
  });

  return () => {
    for (const route of routes.values()) clearTimeout(route.timer);
    routes.clear();
    unsubscribe();
  };
}
