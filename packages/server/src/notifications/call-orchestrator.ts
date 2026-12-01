// patch_call orchestrator (group 11, spec/09).
//
// Receives `patch.call` events from the host, fans out concurrent push
// (urgent) + desktop ring, tracks call state in memory, picks first-accept
// winner, and times out at 30s with a push fallback.

import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type {
  ChatCallRequestEvent,
  ChatCallResponseEvent,
  ChatCallTimeoutEvent,
  ChatCallWinnerEvent,
  NotifyEvent,
  ChatSpeakEvent,
  PatchCallEvent,
} from '@patch/wire';
import type { NotificationRouter } from './router.js';
import type { SpeakTarget } from '../presence.js';
import type { SurfaceKind, WsHub } from '../ws-hub.js';

/**
 * Group 12 (DX-3): only ringer-capable surfaces (mobile + desktop per spec/09)
 * should receive `chat.call_request`. Web and terminal don't ring; voice-device
 * is its own audio loop and must not double-ring. The accept/winner/timeout
 * fanout intentionally still goes to ALL surfaces (asymmetric) so any UI
 * showing pre-call hints can clear cleanly.
 */
const RINGER_KINDS: ReadonlySet<SurfaceKind> = new Set<SurfaceKind>(['mobile', 'desktop']);
/** Where an automatic answer goes: the phone, which can pause other playback for it. */
const PHONE_KINDS: ReadonlySet<SurfaceKind> = new Set<SurfaceKind>(['mobile']);

export interface CallState {
  callId: string;
  chatId: string;
  status: 'ringing' | 'accepted' | 'declined' | 'timeout' | 'spoken';
  startedAt: number;
  message?: string;
  acceptedSurfaceId?: string;
  timeoutHandle?: NodeJS.Timeout;
}

export interface CallOrchestratorDeps {
  logger: Logger;
  wsHub: WsHub;
  router: NotificationRouter;
  /** Default 30000. */
  timeoutMs?: number;
  nowMs?: () => number;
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
  isChatSnoozed?: (chatId: string) => boolean;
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
  private readonly calls = new Map<string, CallState>();
  /**
   * Group 12 (MED-4): GC window for resolved calls. Late `chat.call_response`
   * frames within this window still see the resolved state (so the dedupe
   * branch in `handleResponse` can log "response after resolve" rather than
   * "unknown call"). After it elapses we drop the entry to bound memory.
   */
  private static readonly GC_DELAY_MS = 60_000;

  constructor(private readonly deps: CallOrchestratorDeps) {}

  /** Schedule entry deletion `GC_DELAY_MS` after a call resolves. */
  private scheduleGc(callId: string): void {
    const t = setTimeout(() => {
      this.calls.delete(callId);
    }, CallOrchestrator.GC_DELAY_MS);
    t.unref?.();
  }

  /** Inbound from host: a chat invoked patch_call. */
  async startCall(event: PatchCallEvent): Promise<string> {
    const callId = this.deps.idGenerator ? this.deps.idGenerator() : randomUUID();
    const now = this.now();
    const state: CallState = {
      callId,
      chatId: event.chatId,
      status: 'ringing',
      startedAt: now,
      ...(event.message !== undefined ? { message: event.message } : {}),
    };
    this.calls.set(callId, state);

    if (this.deps.isChatSnoozed?.(event.chatId)) {
      state.status = 'timeout';
      const ev: ChatCallTimeoutEvent = { type: 'chat.call_timeout', callId };
      this.deps.wsHub.sendToAll(ev);
      this.scheduleGc(callId);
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
      state.status = 'declined';
      const ev: ChatCallTimeoutEvent = { type: 'chat.call_timeout', callId };
      this.deps.wsHub.sendToAll(ev);
      this.scheduleGc(callId);
      this.deps.logger.info({ callId, chatId: event.chatId }, 'call: not placed, calls are off');
      return callId;
    }

    // spec/09 § Reaching the user — under `auto-notify` a call does not ring.
    // The message is spoken aloud on the surface the user is at, in a short
    // session that holds no microphone, and nothing is accepted or answered.
    // The call resolves immediately: there is nobody to wait 30 seconds for.
    if (this.deps.reach?.() === 'auto-notify' && event.message !== undefined) {
      const target = this.deps.speakTarget?.() ?? null;
      if (target) {
        const speak: ChatSpeakEvent = {
          type: 'chat.speak',
          callId,
          chatId: event.chatId,
          message: event.message,
        };
        const sent = this.deps.wsHub.sendToSurface(target.surfaceId, speak);
        this.deps.logger.info(
          { callId, chatId: event.chatId, surfaceId: target.surfaceId, sent, why: target.evidence },
          sent
            ? 'call: spoken on one surface (auto-notify)'
            : 'call: chosen surface has no live connection (auto-notify)',
        );
        if (!sent) {
          await this.pushInstead(callId, event.chatId, event.message);
        }
      } else {
        this.deps.logger.info(
          { callId, chatId: event.chatId },
          'call: no surface to speak on (auto-notify); notifying',
        );
        await this.pushInstead(callId, event.chatId, event.message);
      }
      state.status = 'spoken';
      this.scheduleGc(callId);
      return callId;
    }

    // spec/06 § The feed — a feed line is spoken or not placed. Under `notify`
    // it does not ring: the chat's own finish notification already went out.
    if (event.speakOnly === true) {
      state.status = 'timeout';
      this.scheduleGc(callId);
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
    if (agentCalls.autoAnswer && this.deps.userAtComputer?.() !== true) {
      const answer: ChatCallRequestEvent = {
        type: 'chat.call_request',
        callId,
        chatId: event.chatId,
        autoAnswer: true,
        ...(event.message !== undefined ? { message: event.message } : {}),
      };
      this.deps.wsHub.sendToKinds(PHONE_KINDS, answer);
      try {
        await this.deps.router.route({
          type: 'notify',
          chatId: event.chatId,
          channel: 'push',
          message: event.message ?? '',
          priority: 'urgent',
          kind: 'call',
          callId,
          autoAnswer: true,
        });
      } catch (err) {
        this.deps.logger.warn({ err: (err as Error).message, callId }, 'call: push fanout failed');
      }
      this.armTimeout(state);
      this.deps.logger.info({ callId, chatId: event.chatId }, 'call: answering automatically');
      return callId;
    }

    // Fan out: concurrent push (urgent, kind=call) + desktop ring + chat.call_request.
    const ring: ChatCallRequestEvent = {
      type: 'chat.call_request',
      callId,
      chatId: event.chatId,
      ...(event.message !== undefined ? { message: event.message } : {}),
    };
    // Ringer-only fanout (mobile + desktop). Other surfaces still receive
    // chat.call_winner / chat.call_timeout below to clear any UI state.
    this.deps.wsHub.sendToKinds(RINGER_KINDS, ring);

    const desktopNotify: NotifyEvent = {
      type: 'notify',
      chatId: event.chatId,
      channel: 'desktop',
      message: event.message ?? 'Patch is calling',
      kind: 'call',
      callId,
    };
    // The push's title already says Patch is calling; its body is the agent's
    // reason, which the phone opens the call with, and is empty without one.
    const pushNotify: NotifyEvent = {
      type: 'notify',
      chatId: event.chatId,
      channel: 'push',
      message: event.message ?? '',
      priority: 'urgent',
      kind: 'call',
      callId,
    };
    // Concurrent: don't await desktop (non-async); fire push.
    try {
      await this.deps.router.route(desktopNotify);
    } catch (err) {
      this.deps.logger.warn({ err: (err as Error).message, callId }, 'call: desktop fanout failed');
    }
    try {
      await this.deps.router.route(pushNotify);
    } catch (err) {
      this.deps.logger.warn({ err: (err as Error).message, callId }, 'call: push fanout failed');
    }

    this.armTimeout(state);
    return callId;
  }

  /** Nobody to speak to: the message still reaches the user, as a notification that opens the chat. */
  private async pushInstead(callId: string, chatId: string, message: string): Promise<void> {
    try {
      // It was meant to be heard and was not, so presence holds nothing back.
      await this.deps.router.route(
        { type: 'notify', chatId, channel: 'push', message },
        { suppressOn: 'none' },
      );
    } catch (err) {
      this.deps.logger.warn({ err: (err as Error).message, callId }, 'call: notify failed');
    }
  }

  /** 30s, about as long as a phone rings: then the call is missed (spec/09 § `patch_call`). */
  private armTimeout(state: CallState): void {
    const timeoutMs = this.deps.timeoutMs ?? 30_000;
    state.timeoutHandle = setTimeout(() => {
      void this.timeoutCall(state.callId);
    }, timeoutMs);
    state.timeoutHandle.unref?.();
  }

  /** Inbound from a surface: accept or decline. */
  handleResponse(surfaceId: string, event: ChatCallResponseEvent): void {
    const state = this.calls.get(event.callId);
    if (!state) {
      this.deps.logger.info(
        { callId: event.callId, surfaceId, response: event.response },
        'call: response for unknown call (already resolved?)',
      );
      return;
    }
    if (state.status !== 'ringing') {
      this.deps.logger.info(
        { callId: event.callId, status: state.status },
        'call: response after resolve — ignoring',
      );
      return;
    }
    if (event.response === 'accept') {
      state.status = 'accepted';
      state.acceptedSurfaceId = surfaceId;
      if (state.timeoutHandle) clearTimeout(state.timeoutHandle);
      const winner: ChatCallWinnerEvent = {
        type: 'chat.call_winner',
        callId: event.callId,
        acceptedSurfaceId: surfaceId,
      };
      this.deps.wsHub.sendToAll(winner);
      this.deps.logger.info(
        { callId: event.callId, surfaceId, chatId: state.chatId },
        'call: accepted',
      );
      this.scheduleGc(event.callId);
      return;
    }
    // decline — but other surfaces may still accept. Don't resolve yet
    // unless this is the only ringing surface; let the timeout do it
    // otherwise. v1 keeps it simple: a decline doesn't end the call (per
    // spec/09 the user can decline on one device but accept on another).
    this.deps.logger.info(
      { callId: event.callId, surfaceId },
      'call: surface declined (others may still accept)',
    );
  }

  private async timeoutCall(callId: string): Promise<void> {
    const state = this.calls.get(callId);
    if (!state) return;
    if (state.status !== 'ringing') return;
    state.status = 'timeout';
    if (state.timeoutHandle) clearTimeout(state.timeoutHandle);
    const ev: ChatCallTimeoutEvent = { type: 'chat.call_timeout', callId };
    this.deps.wsHub.sendToAll(ev);
    // Fallback push.
    const fallback: NotifyEvent = {
      type: 'notify',
      chatId: state.chatId,
      channel: 'push',
      message: state.message ?? 'Missed call from Patch',
      priority: 'urgent',
    };
    try {
      await this.deps.router.route(fallback);
    } catch (err) {
      this.deps.logger.warn(
        { err: (err as Error).message, callId },
        'call: timeout fallback push failed',
      );
    }
    this.deps.logger.info({ callId, chatId: state.chatId }, 'call: timed out');
    this.scheduleGc(callId);
  }

  /** Test introspection: number of in-memory call entries. */
  size(): number {
    return this.calls.size;
  }

  /** Test introspection. */
  getCall(callId: string): CallState | undefined {
    return this.calls.get(callId);
  }

  /** Clean up timeouts on shutdown. */
  shutdown(): void {
    for (const state of this.calls.values()) {
      if (state.timeoutHandle) clearTimeout(state.timeoutHandle);
    }
    this.calls.clear();
  }

  private now(): number {
    return this.deps.nowMs ? this.deps.nowMs() : Date.now();
  }
}
