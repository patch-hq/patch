// What this host asks of the server for a chat or for a person's own terminal: read, send to, stop, snooze or spawn a chat, wait for a reply, web bot auth. Every action on a chat goes through the server, which routes it to the owning host, this one included.

import type { ServerRequest, WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { RemoteSpawnError } from '../control/errors.js';
import {
  REMOTE_RELAY_TIMEOUT_MS,
  RemoteRelayError,
  throwIfRefused,
  type Relayed,
} from '../remote-relay.js';
import { REMOTE_SPAWN_TIMEOUT_MS, type RemoteSpawnRequest } from '../remote-spawn.js';
import type { ServerAsks } from '../server-asks.js';
import { webBotAuthFromServer } from '../webBotAuth.js';
import type { CallAction } from '../calls/callAction.js';
import { accessOf, throwIfNotAllowed, type Asking } from '../permission/asking.js';

export interface RemoteHostDeps {
  asks: ServerAsks;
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
  const { hostId, asks } = d;
  const offline = (tool: string): RemoteRelayError =>
    new RemoteRelayError(
      'host_not_registered',
      `${tool}: the link to the Patch server is down; chats are reached through the server`,
    );

  /** Asks the server for `tool` and returns its answer, or throws what the owning host refused with. */
  const relay = async <Q extends ServerRequest>(
    tool: string,
    a: {
      frame: (requestId: string) => Q;
      describeTimeout: () => string;
      timeoutMs?: number | null;
      /** A drop ends the wait at once where the server forgets the ask with the link. */
      drop?: 'fail';
      down?: 'hold';
    },
  ) => {
    const answer = await asks.ask({
      frame: a.frame,
      timeoutMs: a.timeoutMs === undefined ? REMOTE_RELAY_TIMEOUT_MS : a.timeoutMs,
      ...(a.drop ? { drop: a.drop } : {}),
      ...(a.down ? { down: a.down } : {}),
      failures: {
        offline: () => offline(tool),
        lost: () =>
          new RemoteRelayError(
            'host_not_registered',
            `${tool}: the link to the Patch server dropped before the answer came`,
          ),
        timeout: () => new RemoteRelayError('sdk_error', a.describeTimeout()),
      },
    });
    throwIfRefused(answer as Relayed, 'the owning host refused the call without a reason');
    return answer;
  };

  let movesCalls = false;
  /** A server that predates moving calls drops the frame unread, so it is said at once. */
  const assertServerMovesCalls = (tool: string): void => {
    if (!asks.isOnline()) throw offline(tool);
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

  return {
    async spawnViaServer(req: RemoteSpawnRequest): Promise<{ chatId: string }> {
      const spawn = d.isRestricted(req.sourceChatId) ? { ...req, restricted: true as const } : req;
      const where = `patch_spawn: host ${req.host}`;
      const answer = await asks.ask({
        frame: (requestId) => ({
          type: 'patch.spawn',
          sourceChatId: spawn.sourceChatId,
          hostId: spawn.host,
          folder: spawn.folder,
          ...(spawn.model !== undefined ? { model: spawn.model } : {}),
          prompt: spawn.prompt ?? '',
          ...(spawn.preferredAccountId !== undefined
            ? { preferredAccountId: spawn.preferredAccountId }
            : {}),
          ...(spawn.name !== undefined ? { name: spawn.name } : {}),
          ...(spawn.permissionMode !== undefined ? { permissionMode: spawn.permissionMode } : {}),
          ...(spawn.hidden !== undefined ? { hidden: spawn.hidden } : {}),
          ...(spawn.goal !== undefined ? { goal: spawn.goal } : {}),
          ...(spawn.disabledTools !== undefined ? { disabledTools: spawn.disabledTools } : {}),
          ...(spawn.restricted ? { restricted: spawn.restricted } : {}),
          requestId,
        }),
        timeoutMs: REMOTE_SPAWN_TIMEOUT_MS,
        failures: {
          offline: () => offline('patch_spawn'),
          lost: () =>
            new RemoteSpawnError(
              'sdk_error',
              `${where}: the link to the Patch server dropped; the chat may or may not have been created there`,
            ),
          timeout: (ms) =>
            new RemoteSpawnError(
              'sdk_error',
              `${where} did not answer within ${Math.round(ms / 1000)}s; the chat may or may not have been created there`,
            ),
        },
      });
      if (answer.ok && answer.chatId !== undefined) return { chatId: answer.chatId };
      throwIfNotAllowed(accessOf(answer));
      throw new RemoteSpawnError(
        answer.error?.code ?? 'sdk_error',
        `${where} refused: ${
          answer.error?.message ??
          (answer.ok
            ? 'the host reported the spawn done without naming the chat'
            : 'the target host refused the spawn without a reason')
        }`,
      );
    },
    webBotAuth: webBotAuthFromServer(d.configuredServerUrl, async (url, directoryUrl) => {
      const host = new URL(url).host;
      const answer = await relay('web bot auth', {
        down: 'hold',
        describeTimeout: () => `the Patch server did not sign ${host} in time`,
        frame: (requestId) => ({
          type: 'web_bot_auth.sign_request',
          hostId,
          requestId,
          authority: host,
          directoryUrl,
        }),
      });
      return (answer.result as { headers: Record<string, string> }).headers;
    }),
    async peekFromServer(req: Target & { limit?: number }, asking: Asking) {
      const answer = await relay('patch_peek', {
        describeTimeout: didNotAnswer('patch_peek'),
        frame: (requestId) => ({
          type: 'patch.peek.request',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
          ...asking,
        }),
      });
      return answer.result as {
        chat_state: unknown;
        events: unknown[];
        truncated: boolean;
        pending: unknown[];
      };
    },
    async historyFromServer(req: Target & { fromSeq?: number; limit?: number }, asking: Asking) {
      const answer = await relay('patch_history', {
        describeTimeout: didNotAnswer('patch_history'),
        frame: (requestId) => ({
          type: 'patch.history.request',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...(req.fromSeq !== undefined ? { fromSeq: req.fromSeq } : {}),
          ...(req.limit !== undefined ? { limit: req.limit } : {}),
          ...asking,
        }),
      });
      return answer.result as {
        events: WireEvent[];
        pending: unknown[];
        nextFromSeq?: number;
      };
    },
    async replyFromServer(req: Target & { localId: string }, asking: Asking): Promise<string> {
      // The reply comes when the chat has answered, however long that takes; a dropped link ends the wait.
      const answer = await relay('the reply', {
        timeoutMs: null,
        drop: 'fail',
        describeTimeout: () => 'the reply never came',
        frame: (requestId) => ({ type: 'patch.reply.request', requestId, ...req, ...asking }),
      });
      return (answer.result as { text: string }).text;
    },
    async sendToViaServer(
      req: Target & {
        message: string;
        localId: string;
        revealTarget: boolean;
        goal?: string;
        confirmArchived?: boolean;
      },
      asking: Asking,
    ): Promise<SendToResult> {
      const answer = await relay('patch_send_to', {
        describeTimeout: () =>
          `patch_send_to: chat ${req.targetChatId}'s host did not answer in time`,
        frame: (requestId) => ({
          type: 'patch.send_to',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          message: req.message,
          localId: req.localId,
          requestId,
          revealTarget: req.revealTarget,
          ...(req.goal !== undefined ? { goal: req.goal } : {}),
          ...(req.confirmArchived ? { confirmArchived: true } : {}),
          ...asking,
        }),
      });
      return {
        queued: answer.queued ?? false,
        targetWasArchived: answer.targetWasArchived ?? false,
        ...(answer.held ? { held: answer.held } : {}),
      };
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
      const answer = await relay('patch_switch_call', {
        describeTimeout: didNotAnswer('patch_switch_call'),
        frame: (requestId) => ({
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
      });
      return answer.callId !== undefined ? { callId: answer.callId } : {};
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
      // A clip is answered once it has been heard, up to two minutes on.
      const answer = await relay('the call', {
        timeoutMs: 150_000,
        describeTimeout: didNotAnswer('the call'),
        frame: (requestId) => ({ type: 'patch.call_action', requestId, ...req, ...asking }),
      });
      return answer.outcome ?? 'no_call';
    },
    async stopViaServer(req: Target, asking: Asking): Promise<void> {
      await relay('patch_stop', {
        describeTimeout: () => `patch_stop: chat ${req.targetChatId}'s host did not answer in time`,
        frame: (requestId) => ({
          type: 'patch.stop',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          requestId,
          ...asking,
        }),
      });
    },
    async snoozeViaServer(
      req: Target & { snoozedUntil: number | null },
      asking: Asking,
    ): Promise<void> {
      await relay('patch_snooze', {
        describeTimeout: () =>
          `patch_snooze: chat ${req.targetChatId}'s host did not answer in time`,
        frame: (requestId) => ({
          type: 'patch.snooze',
          sourceChatId: req.sourceChatId,
          targetChatId: req.targetChatId,
          snoozedUntil: req.snoozedUntil,
          requestId,
          ...asking,
        }),
      });
    },
  };
}
export type RemoteHost = ReturnType<typeof createRemoteHost>;
