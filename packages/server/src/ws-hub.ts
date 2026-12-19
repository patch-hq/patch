import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type WebSocket from 'ws';
import {
  CLOSE_SERVER_RESTARTING,
  restartingReason,
  type AuthOkHost,
  type HostAccountEvent,
  type WireEvent,
} from '@patch/wire';
import type { SurfaceKind } from '@patch/auth';
import { lineUp, type ServerMoveRecord } from '@patch/wire';
import { CALL_RESUME_WINDOW_MS } from '@patch/wire/audio';
import type { SurfaceConnections } from './areas/connections.js';
import type { ActivityLog } from './activity-log.js';
import type { RecordStore } from './record-store.js';
import type { Roster } from './roster.js';
import type { ChatState } from './chat-state.js';
import type { ComposerDraftStore } from './composer-drafts.js';
import type { DraftAttachmentStore } from './draft-attachments.js';
import type { HostAwayTimers } from './host-away.js';
import type { HostIngest } from './host-ingest.js';
import type { HostLink } from './host-link.js';
import type { NewChatDraftStore } from './new-chat-drafts.js';
import type { TaskStore } from './tasks.js';
import type { ClientBuildInfo, PresenceTracker } from './presence.js';
import type { QueueTracker } from './queue-tracker.js';
import type { Registry } from './registry.js';
import type { ServerQueue } from './server-queue.js';
import type { SpeechEngineStore } from './speech-engines.js';
import type { ReadMarkStore } from './read-marks.js';
import type { ViewPositionStore } from './view-position.js';
import type { ChatStateRelay } from './ws/chat-state.js';
import type { HostHello } from './ws/host-hello.js';
import type { HostPresence } from './ws/host-presence.js';
import type { HostReports } from './ws/host-reports.js';
import type { CallRelay } from './ws/call-relay.js';
import { clientIp } from './client-ip.js';

export interface WsHubDeps {
  logger: Logger;
  /** Where the call records are kept across a restart (`CallRelay`). */
  callsPath?: string;
  /** The shared settings as a surface may see them, sent in every greeting. */
  sharedSettings?: () => WireEvent;
  /** Every live timer, sent in every greeting so a surface that reconnects is current. */
  timersSnapshot?: () => WireEvent;
  /** The glance cards held now, sent in the greeting (spec/16 § Glance cards). */
  cardsSnapshot?: () => WireEvent;
  /** The move of this server under way or just ended, sent in the greeting (spec/11 § Moving the server). */
  serverMove?: () => ServerMoveRecord | null;
  registry: Registry;
  presence: PresenceTracker;
  hostLink: HostLink;
  /**
   * Server-side mirror of chat activity. On host-link loss the hub asks it for
   * the chats that were mid-turn, whose completion will never arrive.
   */
  chatState: ChatState;
  /**
   * Chat dwell-session log: `patch_activity`'s sessions (spec/06 § Cross-chat
   * toolset). Recorded where every surface's focus and visibility frames pass,
   * whichever host a chat is on.
   */
  activity?: ActivityLog;
  /** Timings of a host going away and returning (tests shorten them). */
  hostAway?: Partial<HostAwayTimers>;
  /**
   * How long a host announced offline may take to come back before the terminal
   * sessions on it are reported lost (spec/02 § Terminal sessions). Default 120000.
   */
  terminalLossWindowMs?: number;
  /** Why a host that is down went down (`describeHostOffline`), if known. */
  hostOfflineReason?: (hostId: string) => string | undefined;
  /** A surface on a host's own host said the host is going to sleep, or is awake. */
  onHostSleep?: (hostId: string, asleep: boolean) => void;
  /** Told of each chat forced to `errored` by a host-link loss (chat completion notifier). */
  onChatLinkLost?: (chatId: string) => void;
  /**
   * Server-owned composer drafts (spec/14 § Composer): account-wide, written by
   * a surface's set/clear frames and fanned out to every surface.
   */
  composerDrafts?: ComposerDraftStore;
  /** Told of each message a person sends to a chat, once it is handed on. */
  onUserInput?: (chatId: string) => Promise<void>;
  viewPosition?: ViewPositionStore;
  /** The account's read marks; a change reaches every surface as the chat's `chat.state`. */
  readMarks?: ReadMarkStore;
  /** Each surface's last speech-engine report (spec/05 § Speech engines). */
  speechEngines?: SpeechEngineStore;
  /**
   * What each chat is holding behind a running turn, told to a surface that reads
   * the chat's history because the host announces it live only.
   */
  queueTracker?: QueueTracker;
  /** The server-run message queue, when it is turned on. */
  serverQueue?: ServerQueue;
  /**
   * The chat record (spec/01 § Chat record), which answers every history request
   * whether or not the chat's host is online.
   */
  records: RecordStore;
  roster: Roster;
  /** Decides what each host frame becomes in the record (spec/01 § Host outbox). */
  ingest?: HostIngest;
  /** Server-owned new-chat drafts (spec/14 § New chat drafts). */
  newChatDrafts?: NewChatDraftStore;
  tasks?: TaskStore;
  /**
   * The files attached to unsent drafts (spec/14 § Composer → Attachments), one
   * store per draft kind. Their changes fan out like the draft text's do.
   */
  composerAttachments?: DraftAttachmentStore;
  newChatAttachments?: DraftAttachmentStore;
  /**
   * Bind the host's authenticated socket to the host link. Absent: host hellos
   * are rejected (the in-process test link cannot accept a real socket).
   */
  attachHost?: (
    socket: WebSocket,
    hostId: string,
    opts: { outboxEpoch: string; protocol: number },
  ) => void;
  /** Override clock for tests (returns unix seconds). */
  nowSec?: () => number;
  /** Hello-frame timeout (override for tests). */
  helloTimeoutMs?: number;
  /** How often a surface's socket is pinged, and how long it may stay silent (override for tests). */
  surfaceKeepalive?: { pingIntervalMs: number; silenceTimeoutMs: number };
  /** ULID generator for server-side ChatId allocation. */
  idGenerator: () => string;
  /** A call an agent placed rang unanswered: the user is told by notification. */
  onCallMissed?: (record: import('@patch/wire').CallRecord) => void;
  /** A ring ended, answered or not (spec/09 § `patch_call`). */
  onCallRingEnded?: (record: import('@patch/wire').CallRecord) => void;
  /**
   * Content hash of the web bundle this server serves, sent on `auth.ok` so a
   * surface live-reloads after a deploy (spec/14 § Live updates). A getter
   * because the SPA is mounted after the hub; undefined when none is served.
   */
  getAppVersion?: () => string | undefined;
  /**
   * This server's own version and the host build the update channel publishes
   * (its version and the os/arch targets it has artifacts for), so a host on an
   * older build can be told to update (host-lockstep.ts).
   */
  serverVersion?: string;
  publishedHost?: () => { version: string; targets: string[] } | null;
  /** Whether a behind host is told to update on connect (shared `autoUpdateHosts`). Absent: yes. */
  autoUpdateHosts?: () => boolean;
}

export type { SurfaceKind };

/** The pieces `createWsHub` assembles; the hub is their public face. */
export interface WsHubParts {
  connections: SurfaceConnections;
  reports: HostReports;
  calls: CallRelay;
  hostPresence: HostPresence;
  chatRelay: ChatStateRelay;
  hostHello: HostHello;
  /** Take over a newly upgraded socket. */
  connect: (socket: WebSocket, reqId: string, address: string) => void;
  /** Drop every upstream subscription and timer. */
  stop: () => void;
  /** Forget what the routes and searches on a removed host held. */
  forgetRoutesOn: (hostId: string) => void;
}

/** What the rest of the server asks of the hub: who is connected, what hosts reported, and how to reach surfaces. */
export class WsHub {
  constructor(private readonly parts: WsHubParts) {}

  register(app: FastifyInstance): void {
    app.get('/ws', { websocket: true }, (socket, req) => {
      /* v8 ignore next */
      this.parts.connect(socket, req.id ?? 'unknown', clientIp(req));
    });
  }

  /** A surface's call command sent over REST (`POST /api/calls/command`), as the socket frame would carry it. */
  commandCall(
    surface: { surfaceId: string; surfaceKind: string },
    event: import('@patch/wire').CallCommandEvent,
  ): Promise<import('@patch/wire').CallAckEvent> {
    return this.parts.calls.command(surface, event);
  }

  /** Calls whose line is up, by the hosts' records: direct calls included, whose audio never passes through here. */
  callsUp(): number {
    const at = Date.now();
    return this.parts.calls.records().filter(
      (r) =>
        lineUp(r) &&
        // A call lost past the resume window is over: its host ends it, but a host that never
        // returns cannot say so, and it would otherwise hold self-update forever.
        !(r.state === 'lost' && r.lostAt !== undefined && at - r.lostAt > CALL_RESUME_WINDOW_MS),
    ).length;
  }

  /** Drop all upstream subscriptions (test cleanup). */
  shutdown(restartTarget: string | null = null): void {
    this.parts.stop();
    this.parts.connections.closeAll(CLOSE_SERVER_RESTARTING, restartingReason(restartTarget));
  }

  /** The host's last-reported build, or null if it has never linked. */
  getHostBuild(): ClientBuildInfo | null {
    return this.parts.hostHello.getBuild();
  }

  /** Re-check every connected host when the published host build changes. */
  recheckHostVersions(): void {
    this.parts.hostHello.recheckVersions();
  }

  /** The `auth.ok` roster, for `GET /api/hosts`: a REST caller and a connecting surface are told the same. */
  hosts(): AuthOkHost[] {
    return this.parts.reports.roster();
  }

  /** What a host last reported for one backend's accounts, or undefined if it has not. */
  accountReport(hostId: string, backendId: string): HostAccountEvent | undefined {
    return this.parts.reports.accountReport(hostId, backendId);
  }

  /** Where the server can reach `hostId`'s own audio WSS to relay a voice session (`audio-relay.ts`). */
  audioRelayHost(hostId: string): string | undefined {
    return this.parts.reports.audioRelayHost(hostId);
  }

  /** Component ids `hostId` last reported it offers, or undefined if it has not reported. */
  offeredComponents(hostId: string): string[] | undefined {
    return this.parts.reports.offeredComponents(hostId);
  }

  /** Has `hostId` declared it hands script fires their trigger event (spec/08)? */
  takesScriptPayload(hostId: string): boolean {
    return this.parts.reports.takesScriptPayload(hostId);
  }

  /** Does this host take `manager.finished_run`? Undefined until it has described itself. */
  hostManagerFinished(hostId: string): boolean | undefined {
    return this.parts.reports.hostManagerFinished(hostId);
  }

  /** Does this host honour Clear (`chat.rotate_request.carry: false`)? */
  hostManagerClear(hostId: string): boolean {
    return this.parts.reports.hostManagerClear(hostId);
  }

  /**
   * Run a deliberate disconnect (revoke, remove) so the host's offline is
   * announced at once: unlike a network blip, it is not coming straight back.
   */
  disconnectHostNow<T>(hostId: string, fn: () => T): T {
    return this.parts.hostPresence.whileReplacing(hostId, fn);
  }

  /**
   * A host was removed from the account (`DELETE /api/hosts/:hostId`): forget
   * everything cached about it and tell every connected surface, so its host list
   * drops it now. A surface not connected learns it from its next `auth.ok`.
   */
  removeHost(hostId: string): number {
    this.parts.reports.forget(hostId);
    this.parts.calls.forget(hostId);
    this.parts.forgetRoutesOn(hostId);
    return this.sendToAll({ type: 'host.removed', hostId });
  }

  /** Re-publish every host's self-description after the Manager host moved without anyone choosing it. */
  republishAllHosts(): void {
    this.parts.reports.republishAll();
  }

  /** A closing page of a build that predates call commands ends its call by this request, which has no socket to answer on. */
  relayLegacyCallEnd(
    surfaceId: string,
    event: Extract<WireEvent, { type: 'voice.end_call_request' }>,
  ): Promise<unknown> {
    return this.parts.calls.legacyEnd(surfaceId, event);
  }

  /** Send a `chat.state` the server itself produced to every surface. */
  broadcastChatState(event: Extract<WireEvent, { type: 'chat.state' }>): void {
    this.parts.chatRelay.broadcast(event);
  }

  /** Relay a Continue to the chat's host, for a chat the server reads as Failed. */
  forwardContinue(chatId: string, surfaceId: string): Promise<boolean> {
    return this.parts.chatRelay.forwardContinue(chatId, surfaceId);
  }

  connectedSurfaceIds(): string[] {
    return this.parts.connections.connectedSurfaceIds();
  }

  listConnectedSurfaces(): { surfaceId: string; accountId: string; surfaceKind: string }[] {
    return this.parts.connections.listConnectedSurfaces();
  }

  terminateSurface(surfaceId: string, reason?: string): boolean {
    return this.parts.connections.terminateSurface(surfaceId, reason);
  }

  sendToSurface(surfaceId: string, event: WireEvent): boolean {
    return this.parts.connections.sendToSurface(surfaceId, event);
  }

  sendToKinds(surfaceKinds: ReadonlySet<SurfaceKind>, event: WireEvent): number {
    return this.parts.connections.sendToKinds(surfaceKinds, event);
  }

  sendToKind(
    surfaceKind: string,
    event: WireEvent,
    allow?: (surfaceId: string) => boolean,
  ): number {
    return this.parts.connections.sendToKind(surfaceKind, event, allow);
  }

  onBroadcast(tap: (event: WireEvent) => void): () => void {
    return this.parts.connections.onBroadcast(tap);
  }

  sendToAll(event: WireEvent): number {
    return this.parts.connections.sendToAll(event);
  }
}
