// In-process stand-in for the host link: the upstream integration tests inject
// instead of a real socket. Tests push synthetic host events with `emit` and
// read what the server forwarded from `sent`.

import { isInboxEvent, COMMAND_CHAT_PROTOCOL, type WireEvent } from '@patch/wire';
import type { HostInbox } from '../../src/host-inbox.js';
import {
  fanOut,
  whyNotFromHost,
  type HostEventGate,
  type HostEventHandler,
  type HostLink,
} from '../../src/host-link.js';

/**
 * In-process fake HostLink — used by integration tests as the upstream
 * that the server connects to. Tests can also push synthetic events
 * directly via `emit` and inspect what the server forwarded via `sent`.
 */
export class InProcessHostLink implements HostLink {
  /**
   * The host this stand-in link represents. Settable so a test can run two
   * links as two distinct hosts, which is what every multi-host assertion
   * needs.
   */
  private attachedHostId: string | null = 'd1';
  /**
   * Extra hosts this fake reports as online, so a test can exercise
   * multi-host routing without two real sockets. The primary
   * `attachedHostId` is always included while status is online.
   */
  private readonly extraOnline = new Set<string>();
  private readonly hostStatusHandlers = new Set<
    (hostId: string, s: 'online' | 'offline') => void
  >();
  private readonly eventHandlers = new Set<HostEventHandler>();
  private readonly statusHandlers = new Set<(s: 'online' | 'offline') => void>();
  private currentStatus: 'online' | 'offline' = 'online';
  private connectedAt: number | null = Date.now();
  /**
   * Frames this fake link "sent". `hostId` records the host the frame was
   * ADDRESSED to (null when it went through the routing `send()` rather than
   * `sendTo()`), so a test can assert a reply went back to the requester and
   * not to the Manager host.
   */
  readonly sent: Array<{ surfaceId: string; event: WireEvent; hostId?: string }> = [];

  hostId(): string | null {
    return this.attachedHostId;
  }

  /** Test helper: the protocol this link's hosts said in their hello. */
  protocol = COMMAND_CHAT_PROTOCOL;
  /** Hosts a frame has come from: linked, whether or not the test said so. */
  private readonly heardFrom = new Set<string | null>();

  protocolOf(hostId: string): number | undefined {
    return this.isOnline(hostId) || this.heardFrom.has(hostId) ? this.protocol : undefined;
  }

  /** Test helper: become a different host. */
  setHostId(id: string | null): void {
    this.attachedHostId = id;
  }

  /** Test helper: report an ADDITIONAL host as linked. */
  addOnlineHost(id: string): void {
    this.extraOnline.add(id);
    for (const h of this.hostStatusHandlers) h(id, 'online');
  }

  /** Test helper: take one ADDITIONAL host offline. */
  dropOnlineHost(id: string): void {
    if (!this.extraOnline.delete(id)) return;
    for (const h of this.hostStatusHandlers) h(id, 'offline');
  }

  onlineHostIds(): string[] {
    if (this.currentStatus !== 'online') return [];
    const ids = new Set(this.extraOnline);
    if (this.attachedHostId !== null) ids.add(this.attachedHostId);
    return [...ids];
  }

  isOnline(hostId: string): boolean {
    return this.onlineHostIds().includes(hostId);
  }

  /** Test helper: what a path an agent names comes to on this link's hosts, or the code it is refused with. */
  realPath: ((path: string) => string | { code: 'permission_denied' }) | undefined;

  sendTo(hostId: string, surfaceId: string, event: WireEvent): boolean {
    if (!this.reachable) return false;
    this.sent.push({ surfaceId, event, hostId });
    if (
      event.type === 'patch.host_files.request' &&
      event.forAgent === 'resolve' &&
      this.realPath
    ) {
      const { requestId, path = '/home', to } = event;
      const [at, into] = [this.realPath(path), to && this.realPath(to)];
      const answer =
        typeof at === 'string'
          ? { ok: true, path: at, ...(typeof into === 'string' ? { to: into } : {}) }
          : { ok: false, error: { ...at, message: 'refused' } };
      void this.emit({ type: 'patch.host_files.response', requestId, hostId, ...answer }, hostId);
    }
    return true;
  }

  moveOwed(from: string, to: string, chatId: string, placeholder: WireEvent): void {
    this.inbox?.moveChat(from, to, chatId, placeholder);
  }

  onHostStatus(handler: (hostId: string, s: 'online' | 'offline') => void): () => void {
    this.hostStatusHandlers.add(handler);
    return () => {
      this.hostStatusHandlers.delete(handler);
    };
  }

  private inbox: HostInbox | null = null;

  /** Keep what a person asks of a host in the server's inbox, as the real link does, so the server shows it. */
  keepInInbox(inbox: HostInbox): void {
    this.inbox = inbox;
  }

  /** Test helper: the host acknowledges each message sent to it, as a real one does; off for a test that answers itself. */
  takesInput = false;

  /** Test helper: false makes the link answer, as a real one does for a host that is not linked, that nothing went. */
  reachable = true;

  send(surfaceId: string, event: WireEvent): boolean {
    if (!this.reachable) return false;
    this.sent.push({ surfaceId, event });
    if (event.type === 'chat.input' && this.takesInput) {
      const { chatId, localId } = event;
      void this.emit({ type: 'chat.input_ack', chatId, localId });
    }
    if (this.inbox && isInboxEvent(event))
      this.inbox.append(this.routedTo(event), surfaceId, event);
    return true;
  }

  /** The host an unaddressed frame goes to: the one it names, else the one this link stands for. */
  private routedTo(event: WireEvent): string {
    const named = (event as { hostId?: unknown }).hostId;
    return typeof named === 'string' && named !== '' ? named : (this.attachedHostId ?? 'd1');
  }

  sendRouted(surfaceId: string, event: WireEvent): string | null {
    return this.send(surfaceId, event) ? this.routedTo(event) : null;
  }

  /** Test helper: push an event from the host to the server. */
  private eventGate: HostEventGate | null = null;

  setEventGate(gate: HostEventGate): void {
    this.eventGate = gate;
  }

  /** Frames are dealt with one after another, as the real link does; resolves once the handlers that wait have. */
  private frames: Promise<unknown> = Promise.resolve();

  emit(event: WireEvent, fromHostId?: string): Promise<void> {
    const from = fromHostId ?? this.attachedHostId;
    this.heardFrom.add(from);
    const misdirected = from === null ? null : whyNotFromHost(event, from);
    if (misdirected !== null) throw new Error(`the real link refuses this frame: ${misdirected}`);
    const done = this.frames.then(async () => {
      const gated = this.eventGate ? await this.eventGate(event, from) : event;
      const { pending } = fanOut(this.eventHandlers, gated, from, (err) =>
        console.error('InProcessHostLink: event handler threw', err),
      );
      await pending;
    });
    this.frames = done.catch(() => undefined);
    return done;
  }

  injectHostEvent(event: WireEvent): void {
    const from = this.attachedHostId;
    fanOut(this.eventHandlers, event, from, (err) =>
      console.error('InProcessHostLink: event handler threw', err),
    );
  }

  /** Hosts `forget` was called for, in order — for tests to assert on. */
  readonly forgotten: string[] = [];

  expectSpawn(): void {
    /* routing is by the test's own hostId */
  }
  forgetSpawn(): void {
    /* nothing held */
  }
  private readonly forgottenHandlers = new Set<(hostId: string) => void>();
  onHostForgotten(handler: (hostId: string) => void): () => void {
    this.forgottenHandlers.add(handler);
    return () => {
      this.forgottenHandlers.delete(handler);
    };
  }
  forget(hostId: string): boolean {
    this.forgotten.push(hostId);
    for (const h of this.forgottenHandlers) h(hostId);
    const wasOnline = this.isOnline(hostId);
    this.extraOnline.delete(hostId);
    if (wasOnline) for (const h of this.hostStatusHandlers) h(hostId, 'offline');
    if (this.attachedHostId === hostId) this.attachedHostId = null;
    return wasOnline;
  }

  /** Test helper: flip status. */
  setStatus(s: 'online' | 'offline'): void {
    if (this.currentStatus === s) return;
    this.currentStatus = s;
    if (s === 'online') this.connectedAt = Date.now();
    for (const h of this.statusHandlers) h(s);
    if (this.attachedHostId !== null) {
      for (const h of this.hostStatusHandlers) h(this.attachedHostId, s);
    }
  }

  onEvent(handler: HostEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => {
      this.eventHandlers.delete(handler);
    };
  }
  onStatus(handler: (s: 'online' | 'offline') => void): () => void {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }
  status(): 'online' | 'offline' {
    return this.currentStatus;
  }
  lastConnectedAt(): number | null {
    return this.connectedAt;
  }
  async close(): Promise<void> {
    /* nothing to do */
  }
}
