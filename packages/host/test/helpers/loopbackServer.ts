import type { WireEvent } from '@patch/wire';
import pino from 'pino';
import type { Daemon } from '../../src/chatRunner.js';
import { RemoteSpawnError } from '../../src/control/errors.js';
import {
  handleSendTo,
  handleSnooze,
  handleSpawn,
  handleStop,
} from '../../src/link/spawnRequest.js';
import type { SpawnServices } from '../../src/link/spawnRequest.js';
import type { RemoteHost } from '../../src/link/remoteHost.js';
import { RemoteRelayError } from '../../src/remote-relay.js';

/**
 * The server for a one-host test: send, stop and spawn come back to this host's own
 * handlers, as they do through the real server. The server's one decision a caller sees,
 * refusing an archived target that was not confirmed, is the only part stood in for here;
 * `server/test/chat-actions-relay.test.ts` covers the real thing.
 */
export function loopbackServer(
  daemon: Daemon,
  heldAccounts: SpawnServices['heldAccounts'] = () => [],
): Pick<RemoteHost, 'sendToViaServer' | 'stopViaServer' | 'snoozeViaServer' | 'spawnViaServer'> {
  const services: SpawnServices = {
    daemon,
    logger: pino({ level: 'silent' }),
    heldAccounts,
    buildAccountReport: () => {
      throw new Error('buildAccountReport is not wired in this test');
    },
  };
  const answer = (handle: (send: (e: WireEvent) => void) => void): Promise<WireEvent> =>
    new Promise((resolve) => handle(resolve));
  let n = 0;
  const requestId = (): string => `loopback-${++n}`;
  const refusal = (e: { ok: boolean; error?: { code: string; message: string } }): void => {
    if (!e.ok) throw new RemoteRelayError(e.error!.code, e.error!.message);
  };

  return {
    async sendToViaServer(req) {
      const targetWasArchived = daemon.chatState.get(req.targetChatId)?.status === 'archived';
      if (targetWasArchived && !req.confirmArchived) {
        throw new RemoteRelayError('target_archived', `chat ${req.targetChatId} is archived`);
      }
      // The sender, stated as the server does: from the record of the chat, not the message.
      const source = {
        kind: 'chat' as const,
        chatId: req.sourceChatId,
        title: daemon.chatState.get(req.sourceChatId)?.name ?? null,
      };
      const reply = (await answer((send) =>
        handleSendTo(
          { type: 'patch.send_to', requestId: requestId(), ...req, source },
          services,
          send,
        ),
      )) as Extract<WireEvent, { type: 'patch.send_to.response' }>;
      refusal(reply);
      return { queued: reply.queued ?? false, targetWasArchived };
    },
    async stopViaServer(req) {
      const reply = (await answer((send) =>
        handleStop({ type: 'patch.stop', requestId: requestId(), ...req }, services, send),
      )) as Extract<WireEvent, { type: 'patch.stop.response' }>;
      refusal(reply);
    },
    async snoozeViaServer(req) {
      const reply = (await answer((send) =>
        handleSnooze({ type: 'patch.snooze', requestId: requestId(), ...req }, services, send),
      )) as Extract<WireEvent, { type: 'patch.snooze.response' }>;
      refusal(reply);
    },
    async spawnViaServer({ host, prompt, ...req }) {
      const reply = (await answer((send) =>
        handleSpawn(
          {
            type: 'patch.spawn',
            requestId: requestId(),
            hostId: host,
            prompt: prompt ?? '',
            ...req,
          },
          services,
          send,
        ),
      )) as Extract<WireEvent, { type: 'patch.spawn.response' }>;
      if (!reply.ok) throw new RemoteSpawnError(reply.error!.code, reply.error!.message);
      return { chatId: reply.chatId! };
    },
  };
}
