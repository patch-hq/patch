// Everything this host asks of the server or of another host: reading a chat it does not
// own, sending to or stopping one, spawning on another host, and signing for web bot auth.
// Each request waits for its response frame, which `frames` routes back.

import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { createRemoteRelayCoordinator, RemoteRelayError } from '../remote-relay.js';
import { createRemoteSpawnCoordinator, type RemoteSpawnRequest } from '../remote-spawn.js';
import { webBotAuthFromServer } from '../webBotAuth.js';
import type { FrameTable } from './router.js';

export interface RemoteHostDeps {
  hostId: string;
  serverUrl: string;
  logger: Logger;
  emit: (event: WireEvent) => void;
  isOnline: () => boolean;
}

interface Target {
  sourceChatId: string;
  targetChatId: string;
}

export function createRemoteHost(d: RemoteHostDeps) {
  const { hostId, logger } = d;
  /** One coordinator per tool, each minting ids under its own prefix. */
  const relay = <T>(idPrefix: string, response: string, extra: { timeoutMs?: null } = {}) =>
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
  const peeks = relay<{ chat_state: unknown; events: unknown[]; truncated: boolean }>(
    'rpeek',
    'patch.peek.response',
  );
  const histories = relay<{ events: WireEvent[]; nextFromSeq?: number }>(
    'rhist',
    'patch.history.response',
  );
  const sendTos = relay<{ hostName: string } | undefined>('rsend', 'patch.send_to.response');
  // The reply comes when the chat has answered, however long that takes; a dropped link fails every wait.
  const replies = relay<{ text: string }>('rreply', 'patch.reply.response', { timeoutMs: null });
  const stops = relay<undefined>('rstop', 'patch.stop.response');
  const signatures = relay<{ headers: Record<string, string> }>(
    'wba',
    'web_bot_auth.sign_response',
  );

  /** Refuse a read the server cannot answer now, in words, rather than buffering it until it times out. */
  const assertServerReads = (tool: string): void => {
    if (!d.isOnline()) {
      throw new RemoteRelayError(
        'host_not_registered',
        `${tool}: the link to the Patch server is down; chats are read from the server`,
      );
    }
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
    'patch.send_to.response': (event) => sendTos.resolve({ ...event, result: event.held }),
    'patch.reply.response': (event) => replies.resolve(event),
    'patch.stop.response': (event) => stops.resolve(event),
    'web_bot_auth.sign_response': (event) => {
      if (event.hostId === hostId) signatures.resolve(event);
    },
  };

  return {
    frames,
    /** Fails every reply still awaited, after the link drops: the server forgets them too. */
    failReplies: (message: string): void => replies.failAll('host_not_registered', message),
    spawnOnRemoteHost: (req: RemoteSpawnRequest): Promise<{ chatId?: string }> => spawns.spawn(req),
    webBotAuth: webBotAuthFromServer(d.serverUrl, (url, directoryUrl) =>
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
    async peekFromServer(req: Target & { limit?: number }) {
      assertServerReads('patch_peek');
      return await peeks.call(
        (requestId) => ({
          type: 'patch.peek.request',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
        }),
        didNotAnswer('patch_peek'),
      );
    },
    async historyFromServer(req: Target & { fromSeq?: number; limit?: number }) {
      assertServerReads('patch_history');
      return await histories.call(
        (requestId) => ({
          type: 'patch.history.request',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...(req.fromSeq !== undefined ? { fromSeq: req.fromSeq } : {}),
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
        }),
        didNotAnswer('patch_history'),
      );
    },
    replyFromServer(req: Target & { localId: string }): Promise<string> {
      assertServerReads('the reply');
      return replies
        .call(
          (requestId) => ({ type: 'patch.reply.request', requestId, ...req }),
          () => 'the reply never came',
        )
        .then((result) => result.text);
    },
    sendToRemoteChat: (
      req: Target & {
        message: string;
        localId: string;
        voicePrefix?: string;
        revealTarget: boolean;
      },
    ): Promise<{ hostName: string } | undefined> =>
      sendTos.call(
        (requestId) => ({
          type: 'patch.send_to',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          message: req.message,
          localId: req.localId,
          requestId,
          revealTarget: req.revealTarget,
          ...(req.voicePrefix !== undefined ? { voicePrefix: req.voicePrefix } : {}),
        }),
        () => `patch_send_to: chat ${req.targetChatId}'s host did not answer in time`,
      ),
    stopRemoteChat: (req: Target): Promise<void> =>
      stops
        .call(
          (requestId) => ({
            type: 'patch.stop',
            sourceChatId: req.sourceChatId,
            targetChatId: req.targetChatId,
            requestId,
          }),
          () => `patch_stop: chat ${req.targetChatId}'s host did not answer in time`,
        )
        .then(() => undefined),
  };
}
export type RemoteHost = ReturnType<typeof createRemoteHost>;
