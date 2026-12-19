// patch_call policy (spec/09 § `patch_call`).
//
// Receives `patch.call` events from the host and decides how the user is
// reached: not at all (snoozed, calls off), spoken aloud, or rung. A ring is put
// on record by the chat's host, which also answers it and times it out; the
// server only sends the push that wakes a phone, and the one that says it was missed.

import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type {
  CallRecord,
  ChatCallRequestEvent,
  NotifyEvent,
  ChatSpeakEvent,
  PatchCallEvent,
} from '@patch/wire';
import type { NotificationRouter } from './router.js';
import type { SpeakTarget } from '../presence.js';
import type { ChatState } from '../chat-state.js';
import type { HostLink } from '../host-link.js';
import type { SurfaceConnections } from '../areas/connections.js';

export interface CallOrchestratorDeps {
  logger: Logger;
  connections: Pick<SurfaceConnections, 'sendToSurface'>;
  hostLink: Pick<HostLink, 'sendTo'>;
  chats: Pick<ChatState, 'open'>;
  router: NotificationRouter;
  idGenerator?: () => string;
  /**
   * The account's reach setting (spec/09 § Reaching the user). Under
   * `auto-notify` a call is spoken aloud instead of ringing. Unset behaves as
   * `notify`, which is the default and what every existing test expects.
   */
  reach?: () => 'notify' | 'auto-notify';
  /**
   * The one surface a spoken alert goes to: where the user is (spec/09 § Reaching
   * the user). `null` (or unset) when none qualifies, and the message is then
   * sent as a notification.
   */
  speakTarget?: () => SpeakTarget | null;
  /** A snoozed chat never rings or speaks (spec/09 § Snoozed chats): its call resolves as unanswered. */
  isChatSnoozed?: (chatId: string) => Promise<boolean>;
  /**
   * The account's Agents calling you settings (spec/07 § Agent-initiated
   * voice). Unset behaves as calls on, never answered automatically.
   */
  agentCalls?: () => { canCall: boolean; autoAnswer: boolean };
  /**
   * Whether the user is at a computer now (spec/09 § Presence heuristic). An
   * automatic answer is the phone's, for a user away from a desk: at a
   * computer the call rings there as usual, since a computer cannot pause
   * another app's playback for it.
   */
  userAtComputer?: () => boolean;
}

export class CallOrchestrator {
  constructor(private readonly deps: CallOrchestratorDeps) {}

  /** Inbound from host: a chat invoked patch_call. Returns the id the call, if placed, has on record. */
  async startCall(event: PatchCallEvent): Promise<string> {
    const callId = this.deps.idGenerator ? this.deps.idGenerator() : randomUUID();

    if (await this.deps.isChatSnoozed?.(event.chatId)) {
      this.deps.logger.info({ callId, chatId: event.chatId }, 'call: not placed, chat is snoozed');
      return callId;
    }

    // spec/07 § Agent-initiated voice — with Agents can call you off nothing
    // rings and nothing is spoken. The host's tool has already told the agent;
    // this is the server's own record of the setting, so a host holding an
    // older settings snapshot cannot ring past it. A feed line (`speakOnly`) is
    // not an agent calling, so it is not stopped here.
    const agentCalls = this.deps.agentCalls?.() ?? { canCall: true, autoAnswer: false };
    if (!agentCalls.canCall && event.speakOnly !== true) {
      this.deps.logger.info({ callId, chatId: event.chatId }, 'call: not placed, calls are off');
      return callId;
    }

    // spec/09 § Reaching the user — under `auto-notify` a call does not ring.
    // The message is spoken aloud on the surface the user is at, in a short
    // session that holds no microphone, and nothing is accepted or answered.
    if (this.deps.reach?.() === 'auto-notify' && event.message !== undefined) {
      const target = this.deps.speakTarget?.() ?? null;
      if (target) {
        const speak: ChatSpeakEvent = {
          type: 'chat.speak',
          callId,
          chatId: event.chatId,
          message: event.message,
        };
        const sent = this.deps.connections.sendToSurface(target.surfaceId, speak);
        this.deps.logger.info(
          { callId, chatId: event.chatId, surfaceId: target.surfaceId, sent, why: target.evidence },
          sent
            ? 'call: spoken on one surface (auto-notify)'
            : 'call: chosen surface has no live connection (auto-notify)',
        );
        if (!sent) await this.pushInstead(callId, event.chatId, event.message);
      } else {
        this.deps.logger.info(
          { callId, chatId: event.chatId },
          'call: no surface to speak on (auto-notify); notifying',
        );
        await this.pushInstead(callId, event.chatId, event.message);
      }
      return callId;
    }

    // spec/06 § The feed — a feed line is spoken or not placed. Under `notify`
    // it does not ring: the chat's own finish notification already went out.
    if (event.speakOnly === true) {
      this.deps.logger.info(
        { callId, chatId: event.chatId },
        'call: speak-only and reach is notify, not placed',
      );
      return callId;
    }

    // spec/07 § Agent-initiated voice — Answer automatically in hands-free.
    // The phone answers on its own; nothing rings on a computer, and the push
    // carries the flag so a phone woken by it answers too. At a computer the
    // call rings as usual.
    const autoAnswer = agentCalls.autoAnswer && this.deps.userAtComputer?.() !== true;
    const callerName = (await this.deps.chats.open(event.chatId))?.name ?? undefined;
    const ring: ChatCallRequestEvent = {
      type: 'chat.call_request',
      callId,
      chatId: event.chatId,
      ...(autoAnswer ? { autoAnswer: true } : {}),
      ...(event.message !== undefined ? { message: event.message } : {}),
    };
    if (!(await this.ringChatHost(ring))) {
      this.deps.logger.warn({ callId, chatId: event.chatId }, 'call: the chat host is unreachable');
    }

    // The push's title already says Patch is calling; its body is the agent's
    // reason, which the phone opens the call with, and is empty without one.
    const notifies: NotifyEvent[] = [
      ...(autoAnswer
        ? []
        : [
            {
              type: 'notify',
              chatId: event.chatId,
              channel: 'desktop',
              message: event.message ?? 'Patch is calling',
              kind: 'call',
              callId,
            } satisfies NotifyEvent,
          ]),
      {
        type: 'notify',
        chatId: event.chatId,
        channel: 'push',
        message: event.message ?? '',
        priority: 'urgent',
        kind: 'call',
        callId,
        ...(callerName ? { callerName } : {}),
        ...(autoAnswer ? { autoAnswer: true } : {}),
      },
    ];
    for (const notify of notifies) {
      try {
        await this.deps.router.route(notify);
      } catch (err) {
        this.deps.logger.warn(
          { err: (err as Error).message, callId, channel: notify.channel },
          'call: fanout failed',
        );
      }
    }
    return callId;
  }

  /** Nobody to speak to: the message still reaches the user, as a notification that opens the chat. */
  private async pushInstead(callId: string, chatId: string, message: string): Promise<void> {
    try {
      await this.deps.router.route({ type: 'notify', chatId, channel: 'push', message });
    } catch (err) {
      this.deps.logger.warn({ err: (err as Error).message, callId }, 'call: notify failed');
    }
  }

  /** The chat's host puts the ringing call on record; false when it cannot be reached. */
  private async ringChatHost(ring: ChatCallRequestEvent): Promise<boolean> {
    const hostId = (await this.deps.chats.open(ring.chatId))?.hostId;
    return hostId !== undefined && this.deps.hostLink.sendTo(hostId, 'server', ring);
  }

  /** The call rang unanswered (the host's record says so): a push is what the user is left with. */
  async missed(record: CallRecord): Promise<void> {
    try {
      await this.deps.router.route({
        type: 'notify',
        chatId: record.chatId,
        channel: 'push',
        message: record.message ?? 'Missed call from Patch',
        // The ring was the alert; what is left is a record, so no sound.
        priority: 'silent',
      });
    } catch (err) {
      this.deps.logger.warn(
        { err: (err as Error).message, callId: record.callId },
        'call: missed-call push failed',
      );
    }
    this.deps.logger.info({ callId: record.callId, chatId: record.chatId }, 'call: timed out');
  }
}
