import { encode, type VoiceCallsEvent, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { SurfaceConnections, ConnectedSurface } from '../areas/connections.js';
import type { ChatRegistry } from '../chat-registry.js';
import type { HostLink } from '../host-link.js';

export interface LiveCallsDeps {
  logger: Logger;
  hostLink: Pick<HostLink, 'sendTo'>;
  chatRegistry: Pick<ChatRegistry, 'get'>;
  connections: Pick<SurfaceConnections, 'sendToAll'>;
}

type EndCallRequest = Extract<WireEvent, { type: 'voice.end_call_request' }>;
type Call = VoiceCallsEvent['calls'][number];

/**
 * The server's record of which voice calls exist (spec/07). Kept from each
 * host's `voice.call` changes and replaced by its `voice.calls` snapshot on
 * every link (re)connect; a host that goes offline takes its calls with it.
 */
export class LiveCalls {
  private readonly byHost = new Map<string, Map<string, Call>>();
  /** Calls a surface ended, `sessionId → hostId`, until the host stops reporting them. */
  private readonly ended = new Map<string, string>();

  constructor(private readonly deps: LiveCallsDeps) {}

  /** Every live call on the account, as the `voice.calls` a surface replaces its list with. */
  snapshot(): WireEvent {
    return {
      type: 'voice.calls',
      calls: [...this.byHost.values()].flatMap((calls) => [...calls.values()]),
    };
  }

  /** A surface ended a call: record it, tell its host, answer the surface. */
  endFromSurface(conn: ConnectedSurface, event: EndCallRequest): void {
    this.recordEnd(conn.surfaceId, event);
    conn.socket.send(
      encode({ type: 'voice.call_ended', requestId: event.requestId, sessionId: event.sessionId }),
    );
  }

  /**
   * Record a call's end and tell its host to end the session. Shared by a
   * surface's socket frame and a closing page's `POST /api/voice/end`, which
   * has no socket to answer on.
   */
  recordEnd(surfaceId: string, event: EndCallRequest): void {
    for (const [hostId, calls] of this.byHost) {
      if (!calls.delete(event.sessionId)) continue;
      this.ended.set(event.sessionId, hostId);
      this.deps.hostLink.sendTo(hostId, surfaceId, event);
      this.deps.connections.sendToAll(this.snapshot());
      return;
    }
    // Not live yet: the call ended while still connecting, so its host may
    // open it later. Keep the end so that host is told again if it does.
    if (this.ended.has(event.sessionId)) return;
    const hostId = this.deps.chatRegistry.get(event.chatId)?.hostId;
    if (hostId === undefined) return;
    this.ended.set(event.sessionId, hostId);
    this.deps.hostLink.sendTo(hostId, surfaceId, event);
  }

  endOnHost(hostId: string): void {
    const had = (this.byHost.get(hostId)?.size ?? 0) > 0;
    this.byHost.delete(hostId);
    for (const [sessionId, owner] of this.ended) if (owner === hostId) this.ended.delete(sessionId);
    if (had) this.deps.connections.sendToAll(this.snapshot());
  }

  /** A host's complete list of its calls. */
  onSnapshot(event: VoiceCallsEvent, fromHostId: string | null): void {
    if (fromHostId === null) {
      this.deps.logger.error('ws-hub: voice.calls arrived without a sending host; dropped');
      return;
    }
    const reported = new Set(event.calls.map((c) => c.sessionId));
    for (const [sessionId, hostId] of this.ended) {
      if (hostId !== fromHostId) continue;
      if (reported.has(sessionId)) {
        this.tellHostToEnd(hostId, event.calls.find((c) => c.sessionId === sessionId)!);
      } else this.ended.delete(sessionId);
    }
    this.byHost.set(
      fromHostId,
      new Map(event.calls.filter((c) => !this.ended.has(c.sessionId)).map((c) => [c.sessionId, c])),
    );
    this.deps.connections.sendToAll(this.snapshot());
  }

  /** One call started or ended. Returns false when the frame must not reach surfaces. */
  onChange(event: Extract<WireEvent, { type: 'voice.call' }>, fromHostId: string | null): boolean {
    if (fromHostId === null) {
      this.deps.logger.error(
        { sessionId: event.sessionId },
        'ws-hub: voice.call arrived without a sending host; dropped',
      );
      return false;
    }
    const { type: _type, active, ...call } = event;
    let calls = this.byHost.get(fromHostId);
    if (active) {
      if (this.ended.has(call.sessionId)) {
        this.tellHostToEnd(fromHostId, call);
        return false;
      }
      if (!calls) this.byHost.set(fromHostId, (calls = new Map()));
      calls.set(call.sessionId, call);
    } else {
      calls?.delete(call.sessionId);
      this.ended.delete(call.sessionId);
    }
    return true;
  }

  private tellHostToEnd(hostId: string, call: Pick<Call, 'chatId' | 'sessionId'>): void {
    this.deps.hostLink.sendTo(hostId, 'server', {
      type: 'voice.end_call_request',
      chatId: call.chatId,
      sessionId: call.sessionId,
      requestId: `server-${call.sessionId}`,
    });
  }
}
