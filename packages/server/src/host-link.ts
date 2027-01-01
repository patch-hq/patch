// Host link: the sockets hosts dial into the server's `/ws` (spec/10 § Host
// registration), one per host, and the two numbered paths over them.
//
//   host -> server   the host outbox. Each `host.outbox` frame is recorded by
//                    `HostIngest`, then its position is acknowledged, and only
//                    what was recorded is. A frame that is refused is set aside in a
//                    dead-letter file, said in its chat and on the bell, and
//                    acknowledged; the link stays up.
//   server -> host   the host inbox (`host-inbox.ts`). A person's message is on
//                    disk before anyone is told it was accepted, and is sent with
//                    its position until the host acknowledges it.
//
// Everything else a surface or the server sends a host is a live request or
// control: sent now if the host is linked, and logged as not sent if it is not.
// Those are sent again by whoever still wants them.
//
// One socket PER HOST: attaching a second socket for the same host closes the
// older; a socket for a different host is independent.

import type WebSocket from 'ws';
import type { Logger } from 'pino';
import { NOT_A_CHAT_ID, safeChatId } from './chat-id.js';
import { bindHostSocket, INBOX_RESEND_MS } from './host-socket.js';
import {
  carriesRestriction,
  needsRestrictingHost,
  RESTRICTING_PROTOCOL,
  withoutRestriction,
  withGrant,
} from './jobs/outside-access.js';

import {
  COMMAND_CHAT_PROTOCOL,
  DECISION_ANSWERS_PROTOCOL,
  encode,
  hostIdNamesSender,
  isInboxEvent,
  SENSITIVE_ACTIONS_PROTOCOL,
  sentBy,
  START_TOOLS_OFF_PROTOCOL,
  WIRE_PROTOCOL_VERSION,
  type ChatForkRequestEvent,
  type ChatInputEvent,
  type ChatSideRequestEvent,
  type ChatSpawnRequestEvent,
  type JobExecRequestEvent,
  type WireEvent,
} from '@patch/wire';
import type { HostIngest } from './host-ingest.js';
import type { HostInbox, InboxEntry } from './host-inbox.js';

/** Takes the place of a run no host this old may be handed: it names no chat, so applying it does nothing. */
const WITHHELD: WireEvent = { type: 'chat.report_seen_request', chatId: 'withheld' };

/** Whether this starts a chat that must have tools off: the list of the job, or of the chat it continues. */
const startsWithToolsOff = (event: WireEvent): event is ChatSpawnRequestEvent =>
  event.type === 'chat.spawn_request' && (event.disabledTools?.length ?? 0) > 0;

/** Whether this message answers a decision card, which only a host of protocol 29 or later settles. */
const answersCard = (event: WireEvent): event is ChatInputEvent =>
  event.type === 'chat.input' && event.answers !== undefined;

/** The result of a command not sent, as an older host would run a chat's command as itself. */
const commandRefused = ({ jobId, fireId }: JobExecRequestEvent, host: string): WireEvent => ({
  type: 'job.exec_result',
  ...{ jobId, fireId, ok: false, exitCode: null, durationMs: 0, stdout: '', stderr: '' },
  error: `${host} is too old to run a command a chat wrote as that chat. Update it. Nothing was run.`,
});

/** What a handler of a host frame says about it. `refused`: not recorded, do not acknowledge. */
/** What the server's queue may take before it is sent: a message, an edit's fork or a side thread. */
export type RoutedMessage = ChatInputEvent | ChatForkRequestEvent | ChatSideRequestEvent;

export type HostFrameVerdict = 'refused' | void;
/** A handler that must wait for the record answers with a promise; one that rejects means the record is not durable. */
export type HostEventHandler = (
  event: WireEvent,
  fromHostId: string | null,
) => HostFrameVerdict | Promise<HostFrameVerdict>;

/** The gate sees every frame a host sends before any handler and returns what to pass on. */
export type HostEventGate = (
  event: WireEvent,
  fromHostId: string | null,
) => WireEvent | Promise<WireEvent>;

/**
 * Whether this host says who is behind what it asks: its person, or an agent. An older one asks for both in the
 * same words, so nothing is done on its word that an agent would need a person for.
 */
export const saysWhoAsks = (link: Pick<HostLink, 'protocolOf'>, hostId: string): boolean =>
  (link.protocolOf(hostId) ?? 0) >= SENSITIVE_ACTIONS_PROTOCOL;

/**
 * Whether this host says which chat wrote a job's command, and asks the person before a chat moves a TV's
 * bedtime. An older one passes an agent's on as a person's.
 */
export const saysWhichChat = (link: Pick<HostLink, 'protocolOf'>, hostId: string): boolean =>
  (link.protocolOf(hostId) ?? 0) >= COMMAND_CHAT_PROTOCOL;

export const CANNOT_SAY_WHO_ASKS =
  'this computer runs a version of Patch that cannot say whether a person or an agent is asking. Update Patch on it, then try again';

export interface HostLink {
  /**
   * The host on the other end of this link (spec/02 § Host identity).
   *
   * Presence frames name the host they describe, and the authority on which
   * host that is has to be the link itself — reading it back from a registry
   * lookup is how an anonymous `host.offline` gets attributed to the wrong
   * host once there is more than one. `null` before any host has ever
   * attached, in which case there is nothing truthful to announce.
   *
   * With several hosts linked this is the ACCOUNT-DEFAULT host (the linked
   * one most recently attached): the one an unaddressed, chat-less frame belongs to. Anything
   * host-specific must use `sendTo` / `onlineHostIds` instead.
   */
  hostId(): string | null;
  /** Every host with a live link right now. */
  onlineHostIds(): string[];
  /** Is this host's link live? */
  isOnline(hostId: string): boolean;
  /** The wire protocol an online host said in its hello. */
  protocolOf(hostId: string): number | undefined;
  /**
   * Send an event to ONE named host. An inbox event (`isInboxEvent`) is written
   * to the server's disk first and throws if that fails; any other event is sent
   * now. Returns whether it went (or is held): false means it was not sent
   * because the host is not linked, and the caller says so to whoever asked.
   */
  sendTo(hostId: string, surfaceId: string, event: WireEvent, opts?: { direct?: boolean }): boolean;
  /**
   * `chatId`'s entries still owed to `from` go to `to` instead, in order (spec/01 § Host inbox); `placeholder`
   * takes each one's place in `from`'s numbering.
   */
  moveOwed(from: string, to: string, chatId: string, placeholder: WireEvent): void;
  /**
   * Let the server's message queue take every message (`chat.input`, an edit's
   * fork, a side thread) before it is sent, whoever sends it. `direct` sends one
   * past the router: the queue's own hand-over.
   */
  setInputRouter?(router: (surfaceId: string, event: RoutedMessage) => boolean): void;
  /** Which jobs and subscriptions a person has given full access. Until it is set, none have it. */
  setOutsideGrants?(granted: (jobId: string) => boolean, everywhere: () => boolean): void;
  /** Told every frame put on a host's socket, as the host is given it. */
  watchSent?(seen: (event: WireEvent) => void): void;
  /** Subscribe to per-host online/offline transitions. Returns unsub. */
  onHostStatus(handler: (hostId: string, status: 'online' | 'offline') => void): () => void;
  /** Told when a host is removed from the account (`forget`): whatever waited on it will never hear from it again. Returns unsub. */
  onHostForgotten(handler: (hostId: string) => void): () => void;
  /**
   * Send an event from a surface up to the host that owns it: the host the
   * frame names, else the host the frame's chat lives on, else the host
   * most recently attached.
   */
  send(surfaceId: string, event: WireEvent): boolean;
  /**
   * The host `send` would put `event` to, or none, with what `send` tells the surface when it cannot. Sends and
   * tells nothing; `send` routes by it.
   */
  hostFor(event: WireEvent): { hostId: string } | { hostId: null; notice?: string };
  /**
   * Subscribe to events arriving from any host. The handler is told WHICH
   * host sent the frame — a cross-host relay has to know the source to avoid
   * bouncing a frame back to the host that raised it. A handler that returns
   * `refused` for a frame from the host's outbox stops that frame being
   * acknowledged and closes the link. Returns unsub.
   */
  onEvent(handler: HostEventHandler): () => void;
  /** Subscribe to online/offline transitions. Returns unsub. */
  onStatus(handler: (status: 'online' | 'offline') => void): () => void;
  /** Current connection status. */
  status(): 'online' | 'offline';
  /**
   * Epoch-ms of the last time the host link transitioned to `online`, or
   * null if it has never connected. Powers the Settings "host — last
   * heartbeat" line (spec/14 ## Routes; G4 settings task).
   */
  lastConnectedAt(): number | null;
  /**
   * DEV/TEST seam — synthesise an inbound host event into the same handler
   * pipeline a real socket frame would feed. Used by the dev-diag routes to
   * exercise host→surface flows (e.g. `device.session`) against the mock
   * stack, where there is no physical host emitting them. Never reachable in
   * production: the dev-diag routes are gated off there.
   */
  injectHostEvent(event: WireEvent): void;
  /**
   * Look at every frame a host sends before any handler does. The gate returns
   * the frame to pass on, which may be a changed copy. Frames from
   * `injectHostEvent` are not gated.
   */
  setEventGate?(gate: HostEventGate): void;
  /**
   * Drop a host that was removed from the account: close its live socket
   * if any (which announces it offline like any drop), then discard its link
   * state and its inbox — what is owed to it can never be delivered. Returns
   * true if a live socket was closed.
   */
  forget(hostId: string): boolean;
  /** A spawn for `chatId` is in flight to `hostId`: frames about that chat are addressed there until it settles. */
  expectSpawn(chatId: string, hostId: string): void;
  forgetSpawn(chatId: string): void;
  close(): Promise<void>;
}

/**
 * Hand an event to every subscriber, each on its own: one that throws is logged
 * and the rest still get the event. A throw out of the loop used to skip every
 * later subscriber and escape the socket's `message` listener, where on a real
 * socket it is an uncaught exception. Says whether any handler refused or threw:
 * either way the frame was not fully taken.
 */
export function fanOut(
  handlers: Iterable<HostEventHandler>,
  event: WireEvent,
  from: string | null,
  log: (err: Error) => void,
): { refused: boolean; pending: Promise<boolean> | null } {
  let refused = false;
  const waiting: Array<Promise<HostFrameVerdict>> = [];
  for (const h of handlers) {
    try {
      const verdict = h(event, from);
      if (verdict instanceof Promise) waiting.push(verdict);
      else if (verdict === 'refused') refused = true;
    } catch (err) {
      refused = true;
      log(err instanceof Error ? err : new Error(String(err)));
    }
  }
  const pending =
    waiting.length === 0
      ? null
      : Promise.all(waiting).then((verdicts) => verdicts.includes('refused'));
  return { refused, pending };
}

/** Why a frame is not this host's to send (`EVENT_DIRECTIONS`), or null when it is. */
export function whyNotFromHost(event: WireEvent, hostId: string): string | null {
  if (!sentBy('host', event.type)) return `a host may not send ${event.type}`;
  const named = (event as { hostId?: unknown }).hostId;
  if (typeof named === 'string' && named !== hostId && hostIdNamesSender(event.type))
    return `it names another host, ${named}`;
  if (event.type === 'chat.spawned' && !safeChatId(event.chatId)) return NOT_A_CHAT_ID;
  return null;
}

export interface InboundHostLinkOptions {
  logger: Logger;
  /** The numbered, persisted path to hosts (spec/01 § Host inbox). */
  inbox: HostInbox;
  /** What a host's frames become in the record, and the ledger of outbox positions taken. */
  ingest: HostIngest;
  /**
   * An entry a host sent was refused and set aside, or a frame could not be read
   * (spec/01 § Host outbox). `chatId` is absent when it was not about one chat: the
   * server shows it to the account, not only the log.
   */
  onRefused?: (refused: { hostId: string; chatId?: string; message: string }) => void;
  /**
   * Which host a chat lives on (the server's ChatState). A frame that names
   * no host but names a chat belongs to that chat's host — routing it to
   * "whichever host is attached" is the exact bug host addressing exists to
   * prevent. Absent before the registry is wired.
   */
  resolveChatHost?: (chatId: string) => string | null;
  /** A chat's display name, for words said about it. */
  chatName?: (chatId: string) => string | undefined;
  /**
   * Every host this account has ever registered (`Registry.registeredHostIds`)
   * — NOT just the ones with a live link right now. Tells "the default host is
   * this account's only possible answer" from "more than one host this chat
   * could live on, and guessing risks asking the wrong one."
   */
  registeredHostIds?: () => string[];
  /** A host's display name (`Registry.hostName`), falling back to its id. */
  hostName?: (hostId: string) => string | undefined;
  /**
   * Liveness probing of host sockets (spec/12 § Host → server disconnect). A
   * host that vanishes without closing (lid shut, wifi gone) leaves a TCP link
   * that looks open for minutes; a protocol ping every interval, and a
   * terminate when no pong or frame has arrived within the timeout, turns that
   * into an offline transition within seconds. Defaults to the real values.
   */
  keepalive?: { pingIntervalMs: number; pongTimeoutMs: number };
  /** Test seam for `INBOX_RESEND_MS`. */
  inboxResendMs?: number;
  /** Test seam for `DEAD_LETTER_RETRY_BASE_MS`. */
  deadLetterRetryBaseMs?: number;
}

/** One host's live link state. */
interface HostLinkState {
  socket: WebSocket | null;
  status: 'online' | 'offline';
  connectedAt: number | null;
  /** The wire protocol the host on `socket` said in its hello. */
  protocol: number;
  /** inbox position → when it was last put on this host's socket. */
  sentAt: Map<number, number>;
}

/**
 * Inbound-connection-backed HostLink for ANY NUMBER of hosts. Each host
 * dials `/ws` and the hello gate hands us its authenticated socket via
 * `attach(socket, hostId, …)`; this object keeps one entry per host and
 * routes each surface frame to the host it is about.
 */
export class InboundHostLink implements HostLink {
  private readonly hosts = new Map<string, HostLinkState>();
  /** Consecutive failed dead-letter writes per host; cleared by one that works. */
  private readonly deadLetterFailures = new Map<string, number>();
  private readonly eventHandlers = new Set<HostEventHandler>();
  private readonly statusHandlers = new Set<(s: 'online' | 'offline') => void>();
  private readonly hostStatusHandlers = new Set<
    (hostId: string, s: 'online' | 'offline') => void
  >();
  private readonly forgottenHandlers = new Set<(hostId: string) => void>();
  private eventGate: HostEventGate | null = null;
  /** Last host to attach — the account default when nothing else names one. */
  private lastAttachedHostId: string | null = null;
  private closed = false;

  constructor(private readonly opts: InboundHostLinkOptions) {}

  /** Host and chat pairs already told the chat lives elsewhere. */
  private readonly strays = new Set<string>();

  private linkFor(hostId: string): HostLinkState {
    let link = this.hosts.get(hostId);
    if (!link) {
      link = {
        socket: null,
        status: 'offline',
        connectedAt: null,
        protocol: WIRE_PROTOCOL_VERSION,
        sentAt: new Map(),
      };
      this.hosts.set(hostId, link);
    }
    return link;
  }

  /**
   * The account-default host: of the hosts linked now, the one that attached last; with none linked, the last
   * that was. `null` when no host has ever attached.
   */
  hostId(): string | null {
    const linked = [...this.hosts.entries()].filter(([, l]) => l.socket && l.status === 'online');
    if (linked.length > 0)
      return linked.reduce((a, b) => (b[1].connectedAt! >= a[1].connectedAt! ? b : a))[0];
    if (this.lastAttachedHostId !== null) return this.lastAttachedHostId;
    return this.hosts.keys().next().value ?? null;
  }

  onlineHostIds(): string[] {
    return [...this.hosts.entries()].filter(([, l]) => l.status === 'online').map(([id]) => id);
  }

  isOnline(hostId: string): boolean {
    return this.hosts.get(hostId)?.status === 'online';
  }

  protocolOf(hostId: string): number | undefined {
    const link = this.hosts.get(hostId);
    return link?.status === 'online' ? link.protocol : undefined;
  }

  /**
   * Bind an authenticated host socket for ONE host. Frames arriving on it
   * feed `onEvent`; socket close detaches that host only. What the inbox owes
   * the host is sent at once. A second socket for the SAME host closes the
   * older one; a socket for a DIFFERENT host is independent.
   */
  attach(
    socket: WebSocket,
    hostId: string,
    attachOpts: { outboxEpoch: string; protocol: number },
  ): void {
    if (this.closed) {
      try {
        socket.close();
      } catch {
        // ignore — shutting down
      }
      return;
    }
    const link = this.linkFor(hostId);
    if (link.socket && link.socket !== socket) {
      this.opts.logger.warn({ hostId }, 'host re-attached; closing previous host socket');
      const prev = link.socket;
      link.socket = null;
      // Force a genuine offline transition NOW, before the new socket takes
      // over. Without this, the trailing `setStatus(hostId, 'online')`
      // below is a no-op (status never left 'online'), `onHostStatus`
      // handlers never see the drop, and `resolveInFlightChatsOnHostOffline`
      // (ws-hub.ts) never runs — stranding any chat that was running on the
      // now-dead process. `prev.close()`'s own async 'close' handler can't
      // cover this either: by the time it fires, `link.socket` already
      // points at the new socket, so its `link.socket !== socket` guard
      // bails.
      this.setStatus(hostId, 'offline');
      try {
        prev.close();
      } catch {
        // ignore — already gone
      }
    }

    link.socket = socket;
    link.protocol = attachOpts.protocol;
    link.sentAt.clear();
    this.lastAttachedHostId = hostId;
    this.opts.ingest.beginOutbox(hostId, attachOpts.outboxEpoch);

    bindHostSocket(
      {
        opts: this.opts,
        link,
        deadLetterFailures: this.deadLetterFailures,
        deliverInbox: (h, s, all) => this.deliverInbox(h, s, all),
        handleHostFrame: (e, h) => this.handleHostFrame(e, h),
        inject: (e, from) => this.inject(e, from),
        setStatus: (h, s) => this.setStatus(h, s),
      },
      socket,
      hostId,
    );

    this.opts.logger.info({ hostId }, 'host attached');
    this.setStatus(hostId, 'online');
    this.deliverInbox(hostId, socket, true);
  }

  /**
   * Run one host frame through the gate and the handlers, once its chat is held. `why` says at once that a
   * handler would not take it; `done` settles when the handlers that wait for the record have, true if one
   * refused. A frame from the outbox is not acknowledged unless every handler took it.
   */
  private async handleHostFrame(
    event: WireEvent,
    hostId: string,
  ): Promise<{ why: string | null; done: Promise<boolean> | null }> {
    const misdirected = whyNotFromHost(event, hostId);
    if (misdirected !== null) {
      // A peer's own fault, not Patch's: warn (an error line is auto-filed as a bug). Both callers
      // already log the refusal with its reason, a bare frame at warn and an outbox one when set aside.
      return { why: misdirected, done: null };
    }
    const gated = this.eventGate ? await this.eventGate(event, hostId) : event;
    await this.opts.ingest.prepare(gated);
    // A chat's entries are recorded only from the host its row names; no row yet means this host is first to announce it.
    const chatId = (gated as { chatId?: unknown }).chatId;
    const owner = typeof chatId === 'string' ? this.opts.resolveChatHost?.(chatId) : null;
    if (typeof chatId === 'string' && owner && owner !== hostId) {
      // Told once where the chat lives, so a host still holding a copy lets it go.
      const told = `${hostId}\0${chatId}`;
      if (!this.strays.has(told)) {
        this.strays.add(told);
        this.sendTo(hostId, '_server', { type: 'chat.moved', chatId, toHostId: owner, nextSeq: 0 });
      }
      return {
        why: `it now lives on ${this.opts.hostName?.(owner) ?? owner}`,
        done: null,
      };
    }
    const { refused, pending } = fanOut(this.eventHandlers, gated, hostId, (err) =>
      this.opts.logger.error(
        { err: err.message, hostId, type: gated.type },
        'host event handler threw',
      ),
    );
    return { why: refused ? 'the record would not take it' : null, done: pending };
  }

  /** Put everything the inbox owes `hostId` on its socket (all of it, or what is overdue). */
  private deliverInbox(hostId: string, socket: WebSocket, all = false): void {
    const link = this.hosts.get(hostId);
    if (!link || link.socket !== socket || socket.readyState !== socket.OPEN) return;
    const now = Date.now();
    const overdue = this.opts.inboxResendMs ?? INBOX_RESEND_MS;
    for (const entry of this.opts.inbox.pending(hostId)) {
      const sent = link.sentAt.get(entry.position);
      if (!all && sent !== undefined && now - sent < overdue) continue;
      this.transmit(hostId, link, entry);
    }
  }

  private transmit(hostId: string, link: HostLinkState, entry: InboxEntry): void {
    if (!link.socket || link.status !== 'online') return;
    link.sentAt.set(entry.position, Date.now());
    const event = this.forHost(hostId, link, entry);
    this.sent(event);
    link.socket.send(
      encode({
        type: 'host.inbox',
        epoch: this.opts.inbox.epochOf(hostId),
        position: entry.position,
        event: event as never,
      }),
    );
  }

  private sent: (event: WireEvent) => void = () => {};

  watchSent(seen: (event: WireEvent) => void): void {
    this.sent = seen;
  }

  private outsideGranted: (jobId: string) => boolean = () => false;

  private outsideUnrestricted: () => boolean = () => false;

  /** `granted`: this job or subscription follows the account's settings. `everywhere`: all of them do. */
  setOutsideGrants(granted: (jobId: string) => boolean, everywhere: () => boolean): void {
    this.outsideGranted = granted;
    this.outsideUnrestricted = everywhere;
  }

  /**
   * Every run leaves through here, so this is where outside content is told apart (spec/08 § Outside
   * content): the grant as it stands now, and nothing restricted to a host that would not restrict it.
   * Nor a chat to start with tools switched off to a host that would start it with them on.
   */
  private forHost(hostId: string, link: HostLinkState, entry: InboxEntry): WireEvent {
    const event = this.outsideUnrestricted() ? withoutRestriction(entry.event) : entry.event;
    if (link.protocol < DECISION_ANSWERS_PROTOCOL && answersCard(event)) {
      return this.withhold(hostId, entry, event);
    }
    if (link.protocol < START_TOOLS_OFF_PROTOCOL && startsWithToolsOff(event)) {
      return this.withhold(hostId, entry, event);
    }
    if (link.protocol < RESTRICTING_PROTOCOL && carriesRestriction(event)) {
      return this.withhold(
        hostId,
        entry,
        event as Extract<WireEvent, { type: 'chat.input' | 'chat.spawn_request' }>,
      );
    }
    if (
      (event.type !== 'chat.input' && event.type !== 'chat.spawn_request') ||
      event.source?.kind !== 'job'
    )
      return event;
    const stamped = withGrant(
      event,
      this.outsideUnrestricted() || this.outsideGranted(event.source.jobId),
    );
    if (link.protocol >= RESTRICTING_PROTOCOL) return stamped;
    if (needsRestrictingHost(stamped)) return this.withhold(hostId, entry, event);
    // `access` is not a field an older host reads, and its schema refuses one it does not know.
    const { access: _newer, ...source } = stamped.source as Extract<
      NonNullable<typeof event.source>,
      { kind: 'job' }
    >;
    return { ...stamped, source } as WireEvent;
  }

  private withhold(
    hostId: string,
    entry: InboxEntry,
    run: Extract<WireEvent, { type: 'chat.input' | 'chat.spawn_request' }>,
  ): WireEvent {
    this.opts.inbox.withhold(hostId, entry, WITHHELD);
    // After the caller has recorded what it sent, so the refusal finds it.
    queueMicrotask(() => void this.refuseOldHost(hostId, run));
    return WITHHELD;
  }

  /** Said as the host's own refusal would be, so whoever sent it records it. */
  private async refuseOldHost(
    hostId: string,
    run: Extract<WireEvent, { type: 'chat.input' | 'chat.spawn_request' }>,
  ): Promise<void> {
    const name = this.opts.hostName?.(hostId) ?? hostId;
    const message = answersCard(run)
      ? `Patch on ${name} needs to update before it can take an answer to a card. Your words were not sent.`
      : carriesRestriction(run)
        ? `${name} is too old to restrict what a restricted chat sent or scheduled. Update it. It was not delivered.`
        : startsWithToolsOff(run)
          ? `${name} is too old to start a chat with its switched-off tools off. Update it. Nothing was started.`
          : `${name} is too old to restrict a run started by outside content. Update it, or give the job full access.`;
    this.opts.logger.error(
      { hostId, chatId: run.chatId },
      'host-link: a run this host is too old to hold back was not sent',
    );
    const refusal = {
      type: 'chat.error',
      chatId: run.chatId,
      error: { code: 'capability_unsupported', message },
      ...(run.type === 'chat.input' ? { rejectedLocalId: run.localId } : {}),
    } as WireEvent;
    try {
      this.inject(this.eventGate ? await this.eventGate(refusal, hostId) : refusal, hostId);
    } catch (err) {
      this.opts.logger.error({ err, hostId }, 'host-link: the refusal could not be recorded');
    }
  }

  /** Chats whose spawn is in flight → the host spawning them: that host is known before the roster has a row. */
  private readonly spawning = new Map<string, string>();

  expectSpawn(chatId: string, hostId: string): void {
    this.spawning.set(chatId, hostId);
  }

  forgetSpawn(chatId: string): void {
    this.spawning.delete(chatId);
  }

  send(surfaceId: string, event: WireEvent): boolean {
    const route = this.hostFor(event);
    if (route.hostId !== null) return this.sendTo(route.hostId, surfaceId, event);
    this.opts.logger.error(
      { type: event.type, surfaceId },
      'host-link: no host to route this frame to; not sent',
    );
    const chatId = (event as { chatId?: unknown }).chatId;
    if (route.notice !== undefined && typeof chatId === 'string') {
      this.refuse(chatId, surfaceId, event, route.notice);
    }
    return false;
  }

  hostFor(event: WireEvent): { hostId: string } | { hostId: null; notice?: string } {
    const named = (event as { hostId?: unknown }).hostId;
    if (typeof named === 'string' && named.length > 0) {
      return { hostId: named };
    }
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId === 'string' && chatId.length > 0) {
      const host = this.spawning.get(chatId) ?? this.opts.resolveChatHost?.(chatId) ?? null;
      if (host !== null && host.length > 0) {
        return { hostId: host };
      }
      // The server does not know this chat's host. With ONE host ever registered
      // the default host below IS that chat's host. With more, a guess can
      // be WRONG — a chat on a different host would be misrouted and come back a
      // false `chat_not_found` — so say so now instead of holding a message for a
      // host nobody can name.
      const registered = this.opts.registeredHostIds?.() ?? [];
      if (registered.length > 1) {
        const names = registered
          .filter((id) => !this.isOnline(id))
          .map((id) => this.opts.hostName?.(id) ?? id);
        return {
          hostId: null,
          notice:
            names.length === 0
              ? "This chat's host is not known to the server. Message not sent."
              : `This chat's host is not known to the server (${names.join(' or ')} offline). Message not sent.`,
        };
      }
    }
    const registered = this.opts.registeredHostIds?.() ?? [];
    const fallback = this.hostId() ?? (registered.length === 1 ? registered[0]! : null);
    if (fallback !== null) return { hostId: fallback };
    return 'localId' in event && typeof chatId === 'string'
      ? { hostId: null, notice: 'No host is connected to the server yet. Message not sent.' }
      : { hostId: null };
  }

  /**
   * A frame that cannot be routed is answered to the surface that sent it, naming the message when it has an id.
   * `daemon_unavailable`, not `chat_not_found`: the chat is not gone, and a surface holds the message until its host is back.
   */
  private refuse(chatId: string, surfaceId: string, event: WireEvent, message: string): void {
    this.opts.logger.warn(
      { chatId, surfaceId, type: event.type },
      'host-link: no host to route this frame to; telling the surface, not sent',
    );
    const notice: WireEvent = {
      type: 'chat.error',
      chatId,
      error: { code: 'daemon_unavailable', message },
      ...('localId' in event && typeof event.localId === 'string'
        ? { rejectedLocalId: event.localId }
        : {}),
      forSurfaceId: surfaceId,
    };
    this.inject(notice, null);
  }

  /**
   * Held messages have expired undelivered (spec/12 § Host-offline UX). The
   * notice that replaced each at its inbox position goes to the host if it is
   * here, and every surface is told in the chat with a `held_message_expired`
   * error. Never silent.
   */
  private inputRouter: ((surfaceId: string, event: RoutedMessage) => boolean) | undefined;

  setInputRouter(router: (surfaceId: string, event: RoutedMessage) => boolean): void {
    this.inputRouter = router;
  }

  sendTo(
    hostId: string,
    surfaceId: string,
    event: WireEvent,
    opts?: { direct?: boolean },
  ): boolean {
    if (
      (event.type === 'chat.input' ||
        event.type === 'chat.fork_request' ||
        event.type === 'chat.side_request') &&
      opts?.direct !== true &&
      this.inputRouter?.(surfaceId, event)
    )
      return true;
    const link = this.linkFor(hostId);
    if (event.type === 'job.exec_request' && event.runAs && link.protocol < COMMAND_CHAT_PROTOCOL) {
      // After the caller has recorded what it sent, so the refusal finds it.
      const refusal = commandRefused(event, this.opts.hostName?.(hostId) ?? hostId);
      queueMicrotask(() => this.inject(refusal, hostId));
      return true;
    }
    if (isInboxEvent(event)) {
      // On disk before anyone is told it was accepted. A throw here means it was
      // not accepted: the caller says so to whoever sent it.
      const entry = this.opts.inbox.append(hostId, surfaceId, event);
      if (link.socket && link.status === 'online') this.transmit(hostId, link, entry);
      return true;
    }
    if (link.socket && link.status === 'online') {
      this.sent(event);
      link.socket.send(encode(event));
      return true;
    }
    this.opts.logger.warn(
      { hostId, surfaceId, type: event.type },
      'host-link: host not linked; frame not sent',
    );
    return false;
  }

  moveOwed(from: string, to: string, chatId: string, placeholder: WireEvent): void {
    const link = this.linkFor(to);
    for (const entry of this.opts.inbox.moveChat(from, to, chatId, placeholder)) {
      this.transmit(to, link, entry);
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

  onHostStatus(handler: (hostId: string, s: 'online' | 'offline') => void): () => void {
    this.hostStatusHandlers.add(handler);
    return () => {
      this.hostStatusHandlers.delete(handler);
    };
  }

  onHostForgotten(handler: (hostId: string) => void): () => void {
    this.forgottenHandlers.add(handler);
    return () => {
      this.forgottenHandlers.delete(handler);
    };
  }

  /** Account-wide: online while ANY host is linked. */
  status(): 'online' | 'offline' {
    return this.onlineHostIds().length > 0 ? 'online' : 'offline';
  }

  lastConnectedAt(): number | null {
    let latest: number | null = null;
    for (const link of this.hosts.values()) {
      if (link.connectedAt !== null && (latest === null || link.connectedAt > latest)) {
        latest = link.connectedAt;
      }
    }
    return latest;
  }

  injectHostEvent(event: WireEvent): void {
    this.inject(event, this.hostId());
  }

  /** An event the server makes, shown to the handlers as a host's would be. Nobody acknowledges it. */
  private inject(event: WireEvent, from: string | null): void {
    const { pending } = fanOut(this.eventHandlers, event, from, (err) =>
      this.opts.logger.error({ err: err.message, type: event.type }, 'event handler threw'),
    );
    pending?.catch((err: Error) =>
      this.opts.logger.error({ err: err.message, type: event.type }, 'event handler failed'),
    );
  }

  setEventGate(gate: HostEventGate): void {
    this.eventGate = gate;
  }

  /**
   * spec/10 ## Revocation — sever one host's live socket (if any) without
   * permanently closing the link. A revoked host's next hello is rejected by
   * the gate; this just stops the currently-open socket from relaying. Returns
   * true if a live socket was closed.
   */
  terminateHostSocket(hostId?: string): boolean {
    const ids = hostId !== undefined ? [hostId] : [...this.hosts.keys()];
    let closedAny = false;
    for (const id of ids) {
      const link = this.hosts.get(id);
      if (!link?.socket) continue;
      const socket = link.socket;
      link.socket = null;
      this.setStatus(id, 'offline');
      closedAny = true;
      try {
        socket.close();
      } catch {
        // ignore — already gone
      }
    }
    return closedAny;
  }

  forget(hostId: string): boolean {
    const closed = this.terminateHostSocket(hostId);
    this.hosts.delete(hostId);
    this.opts.inbox.forget(hostId);
    if (this.lastAttachedHostId === hostId) this.lastAttachedHostId = null;
    for (const h of this.forgottenHandlers) h(hostId);
    return closed;
  }

  private setStatus(hostId: string, s: 'online' | 'offline'): void {
    const link = this.linkFor(hostId);
    if (link.status === s) return;
    const accountBefore = this.status();
    link.status = s;
    if (s === 'online') link.connectedAt = Date.now();
    for (const h of this.hostStatusHandlers) h(hostId, s);
    const accountAfter = this.status();
    if (accountBefore !== accountAfter) {
      for (const h of this.statusHandlers) h(accountAfter);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const [id, link] of this.hosts.entries()) {
      const socket = link.socket;
      link.socket = null;
      this.setStatus(id, 'offline');
      if (!socket) continue;
      try {
        socket.close();
      } catch {
        // ignore — already gone
      }
    }
  }
}
