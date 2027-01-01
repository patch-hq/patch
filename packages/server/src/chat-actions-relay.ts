// The one route for acting on a chat: `patch_send_to`, `patch_stop`, `patch_snooze` and
// `patch_spawn` (spec/03 § Cross-chat tools). A host never acts on a chat itself,
// even its own: it sends the frame here, the server finds the owning host (which
// may be the caller's own), forwards it and returns that host's answer.
//
// The server owns the facts a caller cannot know: which host owns a chat, whether
// it is archived, and whether its host is away. The owning host owns execution.

import { lostChatText, type LostChats } from './lost-chats.js';
import type { RefuseAway } from './host-away-refusal.js';
import type { SentMessage, SentMessages } from './sent-messages.js';
import type { Logger } from 'pino';
import {
  DISABLED_TOOLS_PROTOCOL,
  HOST_CALLER_ID,
  type ChatErrorCode,
  type PatchSendToEvent,
  type PatchSendToResponseEvent,
  type PatchSnoozeEvent,
  type PatchSpawnEvent,
  type PatchStopEvent,
  type WireEvent,
} from '@patch/wire';
import type { ApprovalRequired, Refusal as AccessRefusal } from '@patch/wire/access';
import type { ChatState } from './chat-state.js';
import { CANNOT_SAY_WHO_ASKS, saysWhoAsks, type HostLink } from './host-link.js';
import { RESTRICTING_PROTOCOL } from './jobs/outside-access.js';
import { accessFields, wordsFor } from './permissions/answer.js';
import type { Asker, Permissions, Request, Uses } from './permissions/permit.js';
import { use } from './permissions/stance.js';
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
  permissions: Pick<
    Permissions,
    'permit' | 'isItself' | 'isRestricted' | 'refusal' | 'startedRestricted'
  >;
  refuseAway: RefuseAway;
  /** Told of each message a chat's host took from another chat. */
  sentMessages: SentMessages;
  lostChats: Pick<LostChats, 'entry'>;
}

interface Route {
  fromHostId: string;
  /** The message a send carries. */
  message?: (SentMessage & { text: string }) | undefined;
  /** Set on a send that woke an archived chat; stated back to the caller by the server. */
  targetWasArchived: boolean;
  /** Set on a start a restricted turn asked for. */
  startedRestricted?: boolean;
  timer: NodeJS.Timeout;
}

interface Refusal {
  code: ChatErrorCode;
  message: string;
  sensitive?: ApprovalRequired | AccessRefusal;
}

/** A refusal as an answer frame carries it. */
const refused = ({ sensitive, ...error }: Refusal) => ({
  ok: false as const,
  error,
  ...(sensitive === undefined ? {} : accessFields(sensitive)),
});

type Asking = PatchSendToEvent | PatchStopEvent | PatchSnoozeEvent | PatchSpawnEvent;

const startElsewhere = (event: PatchSpawnEvent): Uses => [
  use('chat.start', {
    kind: 'chat',
    name: event.name,
    computer: event.hostId,
    folder: event.folder,
    mode: event.permissionMode,
    prompt: event.prompt,
    goal: event.goal,
    model: event.model,
    account: event.preferredAccountId,
    ...(event.hidden ? { hidden: true } : {}),
  }),
];

export function registerChatActionRelay(deps: ChatActionRelayDeps): () => void {
  const {
    logger,
    hostLink,
    chatState,
    registry,
    permissions,
    refuseAway,
    sentMessages,
    lostChats,
  } = deps;

  /** requestId → who is waiting. Request ids are minted per tool by each host, with their own prefix. */
  const routes = new Map<string, Route>();

  const track = (requestId: string, route: Omit<Route, 'timer'>): void => {
    const timer = setTimeout(() => routes.delete(requestId), RELAY_ROUTE_TTL_MS);
    timer.unref();
    routes.set(requestId, { ...route, timer });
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

  const notAllowed = (sensitive: ApprovalRequired | AccessRefusal): Refusal => ({
    code: 'forbidden',
    message: wordsFor(sensitive),
    sensitive,
  });

  const askerOf = (event: Asking, hostId: string): Asker => ({
    hostId,
    chatId: event.sourceChatId,
    approvalId: event.approvalId,
    restricted: event.restricted,
  });

  /** Why the asking chat's agent may not do this now. The host's own person is not asked about. */
  const denied = async (
    event: Asking,
    fromHostId: string,
    uses: Uses,
    runs: Request['runs'],
    lineage?: Request['lineage'],
  ): Promise<Refusal | undefined> => {
    if (event.sourceChatId === HOST_CALLER_ID)
      return saysWhoAsks(hostLink, fromHostId)
        ? undefined
        : { code: 'capability_unsupported', message: CANNOT_SAY_WHO_ASKS };
    const asker = askerOf(event, fromHostId);
    const permission = await permissions.permit({
      asker,
      uses,
      runs: { op: event.type, ...(runs as object) },
      ...(lineage === undefined ? {} : { lineage }),
    });
    return permission.ok ? undefined : notAllowed(permission.refusal);
  };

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
    { approvalId: _spent, ...event }: Asking,
    fromHostId: string,
    toHostId: string,
    sent: Omit<Route, 'timer' | 'fromHostId'> = { targetWasArchived: false },
  ): void => {
    logger.info(
      { type: event.type, from: fromHostId, to: toHostId },
      'relaying to the owning host',
    );
    track(event.requestId, { fromHostId, ...sent });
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
    const refuse = (refusal: Refusal): void => {
      logger.warn(
        { from: fromHostId, target: event.targetChatId, code: refusal.code },
        'patch.send_to refused',
      );
      respond(refused(refusal));
    };

    // Who sent it is stated here, from this server's record of the chat the asking host owns:
    // nothing the host wrote says so.
    const sender = await chatState.open(event.sourceChatId);
    if (sender?.hostId !== fromHostId) {
      refuse(notAllowed(permissions.refusal('never_for_agents')));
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
    // A message wakes an archived chat, and archiving is deliberate, so the sender must say it means to.
    const targetWasArchived = (await chatState.open(event.targetChatId))?.status === 'archived';
    if (targetWasArchived && event.confirmArchived !== true) {
      refuse({
        code: 'target_archived',
        message: `chat ${event.targetChatId} was archived on purpose, and a message will wake it. Nothing was sent.`,
      });
      return;
    }
    const gone = removed(ownerId, `the computer chat ${event.targetChatId} is on`);
    if (gone) {
      refuse(gone);
      return;
    }
    const restricted = permissions.isRestricted(askerOf(event, fromHostId));
    const online = hostLink.isOnline(ownerId);
    if (online && restricted && !restricts(ownerId)) {
      refuse({
        code: 'capability_unsupported',
        message: `${registry.hostLabel(ownerId)} is too old to restrict a message from a restricted chat. Update it. Nothing was sent.`,
      });
      return;
    }
    // Asked last, so an approval is not used up by a message that could not be sent.
    // An older host still sends a voice prefix, and one still believes it: an agent's words were not spoken.
    const { voicePrefix: _claim, ...said } = event;
    const { message, goal, revealTarget } = said;
    const chat = event.targetChatId;
    const uses: Uses = [use('chat.send', { chat, text: message })];
    if (goal !== undefined) {
      uses.push(use('chat.change', { chat, change: 'Set its goal', value: goal }));
    }
    if (targetWasArchived) {
      uses.push(use('chat.change', { chat, change: 'Bring it back from the archive' }));
    }
    const runs = { message, goal, revealTarget };
    const refusal = await denied(event, fromHostId, uses, runs, 'marked');
    if (refusal) {
      refuse(refusal);
      return;
    }
    const sent = { sourceChatId: event.sourceChatId, targetChatId: chat, localId: event.localId };
    if (!online) {
      // Held on disk and delivered in order when the host returns, as a surface's message is
      // (spec/12 § Host-offline UX): a send never refuses for an absent host.
      hostLink.sendTo(ownerId, BRIDGE_SURFACE_ID, {
        type: 'chat.input',
        chatId: event.targetChatId,
        message: event.message,
        localId: event.localId,
        origin: 'machine',
        source,
        ...(event.revealTarget ? { reveal: true } : {}),
        ...(event.goal !== undefined ? { goal: event.goal } : {}),
        ...(restricted ? { restricted: true as const } : {}),
      });
      sentMessages.add(sent);
      respond({ queued: true, targetWasArchived, held: { hostName: registry.hostLabel(ownerId) } });
      return;
    }
    forward(
      { ...said, source, ...(restricted ? { restricted: true as const } : {}) },
      fromHostId,
      ownerId,
      { targetWasArchived, message: { ...sent, text: message } },
    );
  };

  const stop = async (event: PatchStopEvent, fromHostId: string): Promise<void> => {
    const deny = (error: Refusal): void =>
      answer(fromHostId, {
        type: 'patch.stop.response',
        requestId: event.requestId,
        sourceChatId: event.sourceChatId,
        targetChatId: event.targetChatId,
        ...refused(error),
      });
    const ownerId = await ownerOf(event.targetChatId);
    if (ownerId === null) return deny(notFound(event.targetChatId));
    const refusal =
      reach(ownerId, `the computer chat ${event.targetChatId} is on`) ??
      (await denied(event, fromHostId, [use('chat.stop', { chat: event.targetChatId })], {}));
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
        ...refused(error),
      });
    const ownerId = await ownerOf(event.targetChatId);
    if (ownerId === null) return deny(notFound(event.targetChatId));
    const { snoozedUntil, targetChatId: chat } = event;
    const until = snoozedUntil === null ? 'Not snoozed' : new Date(snoozedUntil).toISOString();
    const refusal =
      reach(ownerId, `the computer chat ${chat} is on`) ??
      (await denied(
        event,
        fromHostId,
        [use('chat.change', { chat, change: 'Snooze it', value: until })],
        { snoozedUntil },
      ));
    if (refusal) return deny(refusal);
    forward(event, fromHostId, ownerId);
  };

  const spawn = async (event: PatchSpawnEvent, fromHostId: string): Promise<void> => {
    // `sourceChatId` is `cli` for a spawn no chat asked for, which names no sender.
    const sender = await chatState.open(event.sourceChatId);
    const byAgent = event.sourceChatId !== HOST_CALLER_ID;
    const restricted = byAgent && permissions.isRestricted(askerOf(event, fromHostId));
    const refusal =
      (byAgent && sender?.hostId !== fromHostId
        ? notAllowed(permissions.refusal('never_for_agents'))
        : undefined) ??
      reach(event.hostId, `computer ${event.hostId}`) ??
      (restricted && !restricts(event.hostId) ? tooOld(event.hostId) : undefined) ??
      ((event.disabledTools?.length ?? 0) > 0 && !keepsToolsOff(event.hostId)
        ? keepsNoTools(event.hostId)
        : undefined) ??
      // A host that can ask has: it alone knows the folder and mode a start comes to.
      (saysWhoAsks(hostLink, fromHostId)
        ? undefined
        : await denied(event, fromHostId, startElsewhere(event), {}));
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
        ...refused(refusal),
      });
      return;
    }
    const { source: _claimed, ...started } = event;
    forward(
      {
        ...started,
        ...(restricted ? { restricted: true as const } : {}),
        ...(sender === undefined
          ? {}
          : { source: { kind: 'chat' as const, chatId: event.sourceChatId, title: sender.name } }),
      },
      fromHostId,
      event.hostId,
      { targetWasArchived: false, startedRestricted: restricted },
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
    if (event.type === 'patch.send_to.response' && route.message) {
      const { text, ...sent } = route.message;
      if (event.ok) sentMessages.add(sent);
      else if (event.error?.code === 'chat_not_found' && fromHostId !== null) {
        const { targetChatId: chatId, localId } = sent;
        lostChats
          .entry({ chatId, localId, text })
          .then((entry) => hostLink.injectHostEvent(entry))
          .catch((err: unknown) =>
            logger.error({ err, chatId }, 'a message to a lost chat could not be written in it'),
          );
        const message = lostChatText(registry.hostLabel(fromHostId));
        answer(route.fromHostId, { ...event, error: { ...event.error, message } });
        return;
      }
    }
    if (route.startedRestricted && 'chatId' in event && event.chatId !== undefined) {
      permissions.startedRestricted(event.chatId);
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
