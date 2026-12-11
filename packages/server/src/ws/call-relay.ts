import type { Logger } from 'pino';
import {
  applyCallRecord,
  EMPTY_CALL_SET,
  legacyAccept,
  legacyCall,
  legacyCalls,
  legacyRing,
  replaceCallSet,
  type CallAckEvent,
  type CallCommandEvent,
  type CallRecord,
  type CallRecordEvent,
  type CallSet,
  type CallSetEvent,
  type ChatCallResponseEvent,
  type VoiceCallEndedEvent,
  type VoiceEndCallRequestEvent,
  type WireEvent,
} from '@patch/wire';
import type { SurfaceKind } from '@patch/auth';

/** Who an older build's ring goes to: phone and desktop, or the phone alone for a call it answers on its own. */
const RINGERS: ReadonlySet<SurfaceKind> = new Set<SurfaceKind>(['mobile', 'desktop']);
const PHONES: ReadonlySet<SurfaceKind> = new Set<SurfaceKind>(['mobile']);

export interface CallRelayDeps {
  logger: Logger;
  sendToAll(event: WireEvent): number;
  sendToKinds(kinds: ReadonlySet<SurfaceKind>, event: WireEvent): number;
  /** An agent's call rang for 30 seconds and nobody answered. */
  onMissed(record: CallRecord): void;
  /** Send to a host as `surfaceId`; false when no link to it is up. */
  sendToHost(hostId: string, surfaceId: string, event: WireEvent): boolean;
  /** The host a chat lives on. */
  hostOfChat(chatId: string): string | undefined;
}

/**
 * Calls pass through the server and are not kept by it (spec/07 § A call is a
 * record): each host owns its calls' records. The server remembers each host's
 * last records so a surface that connects is told every call, sends a surface's
 * commands to the host the call lives on, and tells a host when a surface that
 * held a call has gone.
 */
export class CallRelay {
  private readonly sets = new Map<string, CallSet>();

  constructor(private readonly d: CallRelayDeps) {}

  private records(): CallRecord[] {
    return [...this.sets.values()].flatMap((set) => Object.values(set.calls));
  }

  /** Whether a call's line is up on the chat, so its replies are being read aloud. */
  liveOnChat(chatId: string): boolean {
    return this.records().some((r) => r.chatId === chatId && r.state === 'live');
  }

  /** Every call on the account, for a surface that has just connected or whose view of it changed. */
  snapshot(): WireEvent[] {
    const records = this.records();
    return [{ type: 'call.set', records }, legacyCalls(records)];
  }

  /** A host's record or set: kept, and passed to every surface, with the older builds' form of it. */
  fromHost(hostId: string, event: CallRecordEvent | CallSetEvent): void {
    const known = this.sets.get(hostId) ?? EMPTY_CALL_SET;
    if (event.type === 'call.set') {
      this.sets.set(hostId, replaceCallSet(known, event.records));
      for (const e of this.snapshot()) this.d.sendToAll(e);
      return;
    }
    const before = known.calls[event.record.callId];
    this.sets.set(hostId, applyCallRecord(known, event.record));
    this.d.sendToAll(event);
    const legacy = legacyCall(event.record);
    if (legacy !== null) this.d.sendToAll(legacy);
    const ring = legacyRing(before, event.record);
    if (ring?.type === 'chat.call_request') {
      this.d.sendToKinds(ring.autoAnswer === true ? PHONES : RINGERS, ring);
    } else if (ring !== null) {
      this.d.sendToAll(ring);
    }
    if (before?.state === 'ringing' && event.record.endReason === 'unanswered') {
      this.d.onMissed(event.record);
    }
  }

  /** A build that predates call commands answers a ring with `chat.call_response`. */
  legacyAnswer(
    surface: { surfaceId: string; surfaceKind: string },
    event: ChatCallResponseEvent,
  ): void {
    const accept = legacyAccept(event);
    if (accept !== null) this.command(surface, accept);
  }

  /** The host is gone for good: its calls go with it. */
  forget(hostId: string): void {
    if (!this.sets.delete(hostId)) return;
    for (const e of this.snapshot()) this.d.sendToAll(e);
  }

  private hostOf(
    callId: string | undefined,
    chatId: string | undefined,
    sessionId?: string,
  ): string | undefined {
    for (const [hostId, set] of this.sets) {
      const calls = Object.values(set.calls);
      if (
        calls.some(
          (r) =>
            r.callId === callId ||
            (sessionId !== undefined && (r.callId === sessionId || r.sessionId === sessionId)),
        )
      ) {
        return hostId;
      }
    }
    return chatId === undefined ? undefined : this.d.hostOfChat(chatId);
  }

  /** A surface's command goes to the host its call or chat is on; the surface is told it was handed on. */
  command(
    surface: { surfaceId: string; surfaceKind: string },
    event: CallCommandEvent,
  ): CallAckEvent {
    const hostId = this.hostOf(event.callId, event.chatId);
    const stamped = { ...event, surfaceId: surface.surfaceId, surfaceKind: surface.surfaceKind };
    if (hostId === undefined) {
      this.d.logger.warn(
        { op: event.op, callId: event.callId, chatId: event.chatId },
        'calls: no host for the command',
      );
    } else if (!this.d.sendToHost(hostId, surface.surfaceId, stamped)) {
      this.d.logger.warn(
        { hostId, op: event.op },
        'calls: the host link is down; the command was not delivered',
      );
    }
    return { type: 'call.ack', requestId: event.requestId };
  }

  /** A build that predates commands ends a call by the session it knows. */
  legacyEnd(surfaceId: string, event: VoiceEndCallRequestEvent): VoiceCallEndedEvent {
    const hostId = this.hostOf(undefined, event.chatId, event.sessionId);
    if (hostId !== undefined) this.d.sendToHost(hostId, surfaceId, event);
    return { type: 'voice.call_ended', requestId: event.requestId, sessionId: event.sessionId };
  }

  /** A surface's last connection closed: the hosts holding its calls are told. */
  surfaceGone(surfaceId: string): void {
    for (const [hostId, set] of this.sets) {
      if (Object.values(set.calls).some((r) => r.surfaceId === surfaceId)) {
        this.d.sendToHost(hostId, 'server', { type: 'call.surface_gone', surfaceId });
      }
    }
  }
}
