// What this host asks of the server for a chat or for a person's own terminal: read, send to, stop, snooze or spawn a chat, wait for a reply, web bot auth. Every action on a chat goes through the server, which routes it to the owning host, this one included.

import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { createRemoteRelayCoordinator, RemoteRelayError } from '../remote-relay.js';
import { createRemoteSpawnCoordinator, type RemoteSpawnRequest } from '../remote-spawn.js';
import { webBotAuthFromServer } from '../webBotAuth.js';
import type { CallAction } from '../calls/callAction.js';
import type { LinkPort } from '../linkPort.js';
import type { Asking } from '../permission/asking.js';
import type { FrameTable } from './router.js';

export interface RemoteHostDeps extends Pick<LinkPort, 'emit' | 'isLinkOnline'> {
  hostId: string;
  /** The server's address as configured: where its public web-bot-auth directory is named, never dialled from here. */
  configuredServerUrl: string;
  logger: Logger;
  /** Whether outside content started what the chat does now. */
  isRestricted: (chatId: string) => boolean;
}

interface Target {
  sourceChatId: string;
  targetChatId: string;
}

/** What the owning host and the server say of a delivered message. `held` names the offline host it waits for. */
export interface SendToResult {
  queued: boolean;
  targetWasArchived: boolean;
  held?: { hostName: string };
}

export function createRemoteHost(d: RemoteHostDeps) {
  const { hostId, logger } = d;
  /** One coordinator per tool, each minting ids under its own prefix. */
  const relay = <T>(
    idPrefix: string,
    response: string,
    extra: { timeoutMs?: number | null } = {},
  ) =>
    createRemoteRelayCoordinator<T>({
      emit: d.emit,
      idPrefix,
      ...extra,
      onUnknownResponse: (requestId) =>
        logger.warn({ requestId }, `${response} for an unknown request; dropping`),
    });

  const spawns = createRemoteSpawnCoordinator({
    emit: d.emit,
    onUnknownResponse: (requestId) =>
      logger.warn({ requestId }, 'patch.spawn.response for an unknown request; dropping'),
  });
  const peeks = relay<{
    chat_state: unknown;
    events: unknown[];
    truncated: boolean;
    pending: unknown[];
  }>('rpeek', 'patch.peek.response');
  const histories = relay<{ events: WireEvent[]; pending: WireEvent[]; nextFromSeq?: number }>(
    'rhist',
    'patch.history.response',
  );
  const sendTos = relay<SendToResult>('rsend', 'patch.send_to.response');
  // The reply comes when the chat has answered, however long that takes; a dropped link fails every wait.
  const replies = relay<{ text: string }>('rreply', 'patch.reply.response', { timeoutMs: null });
  const stops = relay<undefined>('rstop', 'patch.stop.response');
  const snoozes = relay<undefined>('rsnooze', 'patch.snooze.response');
  const switches = relay<{ callId?: string }>('rcall', 'patch.call_switch.response');
  // A clip is answered once it has been heard, up to two minutes on.
  const callActions = relay<string>('ract', 'patch.call_action.response', { timeoutMs: 150_000 });
  const signatures = relay<{ headers: Record<string, string> }>(
    'wba',
    'web_bot_auth.sign_response',
  );

  /** Refuse a call the server cannot take now, in words, rather than buffering it until it times out. */
  const assertServerReads = (tool: string): void => {
    if (!d.isLinkOnline()) {
      throw new RemoteRelayError(
        'host_not_registered',
        `${tool}: the link to the Patch server is down; chats are reached through the server`,
      );
    }
  };
  let movesCalls = false;
  /** A server that predates moving calls drops the frame unread, so it is said at once. */
  const assertServerMovesCalls = (tool: string): void => {
    assertServerReads(tool);
    if (movesCalls) return;
    throw new RemoteRelayError(
      'server_too_old',
      `${tool}: the Patch server needs updating before it can do this`,
    );
  };
  const didNotAnswer =
    (tool: string): (() => string) =>
    () =>
      `${tool}: the Patch server did not answer in time`;

  const frames: FrameTable = {
    'patch.spawn.response': (event) => spawns.resolve(event),
    'patch.peek.response': (event) => {
      // A reply with no requestId is a stray frame.
      if (event.requestId !== undefined) peeks.resolve({ ...event, requestId: event.requestId });
    },
    'patch.history.response': (event) => {
      if (event.requestId !== undefined)
        histories.resolve({ ...event, requestId: event.requestId });
    },
    'patch.send_to.response': (event) =>
      sendTos.resolve({
        ...event,
        result: {
          queued: event.queued ?? false,
          targetWasArchived: event.targetWasArchived ?? false,
          ...(event.held ? { held: event.held } : {}),
        },
      }),
    'patch.reply.response': (event) => replies.resolve(event),
    'patch.stop.response': (event) => stops.resolve(event),
    'patch.snooze.response': (event) => snoozes.resolve(event),
    'patch.call_switch.response': (event) =>
      switches.resolve({
        ...event,
        result: event.callId !== undefined ? { callId: event.callId } : {},
      }),
    'patch.call_action.response': (event) =>
      callActions.resolve({ ...event, result: event.outcome ?? 'no_call' }),
    'web_bot_auth.sign_response': (event) => {
      if (event.hostId === hostId) signatures.resolve(event);
    },
  };

  return {
    frames,
    /** Fails every reply still awaited, after the link drops: the server forgets them too. */
    failReplies: (message: string): void => replies.failAll('host_not_registered', message),
    spawnViaServer: (req: RemoteSpawnRequest): Promise<{ chatId: string }> => {
      assertServerReads('patch_spawn');
      return spawns.spawn(d.isRestricted(req.sourceChatId) ? { ...req, restricted: true } : req);
    },
    webBotAuth: webBotAuthFromServer(d.configuredServerUrl, (url, directoryUrl) =>
      signatures
        .call(
          (requestId) => ({
            type: 'web_bot_auth.sign_request',
            hostId,
            requestId,
            authority: new URL(url).host,
            directoryUrl,
          }),
          () => `the Patch server did not sign ${new URL(url).host} in time`,
        )
        .then((result) => result.headers),
    ),
    async peekFromServer(req: Target & { limit?: number }, asking: Asking) {
      assertServerReads('patch_peek');
      return await peeks.call(
        (requestId) => ({
          type: 'patch.peek.request',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
          ...asking,
        }),
        didNotAnswer('patch_peek'),
      );
    },
    async historyFromServer(req: Target & { fromSeq?: number; limit?: number }, asking: Asking) {
      assertServerReads('patch_history');
      return await histories.call(
        (requestId) => ({
          type: 'patch.history.request',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...(req.fromSeq !== undefined ? { fromSeq: req.fromSeq } : {}),
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
          ...asking,
        }),
        didNotAnswer('patch_history'),
      );
    },
    replyFromServer(req: Target & { localId: string }, asking: Asking): Promise<string> {
      assertServerReads('the reply');
      return replies
        .call(
          (requestId) => ({ type: 'patch.reply.request', requestId, ...req, ...asking }),
          () => 'the reply never came',
        )
        .then((result) => result.text);
    },
    sendToViaServer(
      req: Target & {
        message: string;
        localId: string;
        voicePrefix?: string;
        revealTarget: boolean;
        goal?: string;
        confirmArchived?: boolean;
      },
      asking: Asking,
    ): Promise<SendToResult> {
      assertServerReads('patch_send_to');
      return sendTos.call(
        (requestId) => ({
          type: 'patch.send_to',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          message: req.message,
          localId: req.localId,
          requestId,
          revealTarget: req.revealTarget,
          ...(req.voicePrefix !== undefined ? { voicePrefix: req.voicePrefix } : {}),
          ...(req.goal !== undefined ? { goal: req.goal } : {}),
          ...(req.confirmArchived ? { confirmArchived: true } : {}),
          ...asking,
        }),
        () => `patch_send_to: chat ${req.targetChatId}'s host did not answer in time`,
      );
    },
    /** What the server said of itself in its greeting. */
    serverMovesCalls(moves: boolean): void {
      movesCalls = moves;
    },
    async switchCallViaServer(
      req: {
        fromChatId: string;
        targetChatId: string;
        message?: string;
        sourceChatId: string;
        spoken?: true;
      },
      asking: Asking,
    ): Promise<{ callId?: string }> {
      assertServerMovesCalls('patch_switch_call');
      const restricted = asking.restricted === true || d.isRestricted(req.fromChatId);
      return await switches.call(
        (requestId) => ({
          type: 'patch.call_switch',
          requestId,
          sourceChatId: req.sourceChatId,
          fromChatId: req.fromChatId,
          targetChatId: req.targetChatId,
          ...(req.message !== undefined ? { message: req.message } : {}),
          ...(req.spoken ? { spoken: true as const } : {}),
          ...asking,
          ...(restricted ? { restricted: true as const } : {}),
        }),
        didNotAnswer('patch_switch_call'),
      );
    },
    /** Act on a call another host runs: what came of it, `no_call` when there is none. */
    async callActionViaServer(
      {
        mayRingInstead,
        ...req
      }: Target & {
        action: CallAction;
        /** The caller may ring the chat unasked, so a server that cannot say a line into a call is no refusal. */
        mayRingInstead?: true;
      },
      asking: Asking,
    ): Promise<string> {
      if (mayRingInstead && req.action.kind === 'say' && !movesCalls) return 'no_call';
      assertServerMovesCalls('the call');
      return await callActions.call(
        (requestId) => ({ type: 'patch.call_action', requestId, ...req, ...asking }),
        didNotAnswer('the call'),
      );
    },
    async stopViaServer(req: Target, asking: Asking): Promise<void> {
      assertServerReads('patch_stop');
      await stops.call(
        (requestId) => ({
          type: 'patch.stop',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...asking,
        }),
        () => `patch_stop: chat ${req.targetChatId}'s host did not answer in time`,
      );
    },
    async snoozeViaServer(
      req: Target & { snoozedUntil: number | null },
      asking: Asking,
    ): Promise<void> {
      assertServerReads('patch_snooze');
      await snoozes.call(
        (requestId) => ({
          type: 'patch.snooze',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          snoozedUntil: req.snoozedUntil,
          requestId,
          ...asking,
        }),
        () => `patch_snooze: chat ${req.targetChatId}'s host did not answer in time`,
      );
    },
  };
}
export type RemoteHost = ReturnType<typeof createRemoteHost>;
