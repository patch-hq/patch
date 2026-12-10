import { IngressReader } from './wire-ingress.js';
import { randomUUID } from 'node:crypto';
// WebSocket hub at /ws — surface auth gate + host relay.
//
// Per spec/01 + spec/03 + spec/10:
//   - accept WS upgrade, expect `hello` within 5s carrying an EdDSA-JWT
//   - verify JWT against the registry's user public key (and revocation)
//   - relay surface-events up to the host, daemon-events down to surfaces
//   - heartbeats drive presence
//   - dedup `chat.input` on (chatId, localId)
//
// NO FALLBACKS: malformed frame → close(4400). Auth failure → close(4401).
// A hello this protocol no longer accepts → close(4426, 'client too old, update').
// Hello timeout → close(4408).

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type WebSocket from 'ws';
import {
  CLOSE_AUTH_FAILED,
  CLOSE_MALFORMED_FRAME as CLOSE_BAD_FRAME,
  CLOSE_CLIENT_TOO_OLD,
  CLIENT_TOO_OLD_REASON,
  CLOSE_SERVER_RESTARTING,
  restartingReason,
} from '@patch/wire';
import {
  encode,
  FEED_CATCH_UP_REQUEST_ID,
  FEED_LAST_SCREEN_REQUEST_ID,
  isHostAddressedSurfaceEvent,
  MIN_HOST_PROTOCOL,
  OUT_OF_BAND_SEQ,
  WIRE_PROTOCOL_VERSION,
  MIN_SURFACE_PROTOCOL,
  type AuthOkHost,
  type ClaudeSettingsListEvent,
  type HostAccountEvent,
  type HostInfoEvent,
  type FoldersListEvent,
  type VoiceCallsEvent,
  type FeedFollow,
  type WireEvent,
} from '@patch/wire';
import {
  verifySurfaceCredential,
  verifyDaemonKey,
  CredentialExpiredError,
  isDeviceSurfaceKind,
  type SurfaceKind as AuthSurfaceKind,
} from '@patch/auth';
import type { Registry } from './registry.js';
import type { ActivityLog } from './activity-log.js';
import type { PresenceTracker, ClientBuildInfo } from './presence.js';
import type { HostLink } from './host-link.js';
import { HostAway, type HostAwayKind, type HostAwayTimers } from './host-away.js';
import type { ChatRegistry } from './chat-registry.js';
import type { ComposerDraftStore } from './composer-drafts.js';
import type { ViewPositionStore } from './view-position.js';
import type { SpeechEngineStore } from './speech-engines.js';
import { forSurfaces, QUESTION_TOOL, type ChatLogStore } from './chat-log-store.js';
import type { HostFrameVerdict } from './host-link.js';
import type { HostIngest } from './host-ingest.js';
import type { QueueTracker } from './queue-tracker.js';
import type { ServerQueue } from './server-queue.js';
import type { NewChatDraftStore } from './new-chat-drafts.js';
import { TaskOpError, type TaskStore } from './tasks.js';
import type { DraftAttachmentStore } from './draft-attachments.js';
import { hostLockstep, hostStageTarget } from './host-lockstep.js';
import { hostSupport } from './version-report.js';

/**
 * Message shown to the user when an in-flight chat is force-resolved to
 * `errored` because the host link dropped mid-turn (spec/04 § Activity,
 * spec/12). It asks for nothing, because there is nothing to do: the host
 * persists the turns it owes (`pendingTurns` in its chat meta) and re-sends
 * them on hydrate, and a turn that outlived the blip was never interrupted and
 * reports its own completion when the link is back. Do not reword this into an
 * instruction to resend — that describes behaviour the system does not have.
 */

const HELLO_TIMEOUT_MS = 5_000;
/** A surface's socket is pinged this often. */
const SURFACE_PING_INTERVAL_MS = 15_000;
/** A surface's socket that answers nothing for this long is dead, and dropped. */
const SURFACE_SILENCE_TIMEOUT_MS = 60_000;
const AUTH_BUFFER_LIMIT = 50;

// Both live in @patch/wire: a surface needs them to tell a dropped link from a
// REFUSED credential, so they are protocol, not server internals. Re-exported
// here because every existing caller imports them from the hub.
export { CLOSE_BAD_FRAME, CLOSE_AUTH_FAILED };
/** Sockets this server closed itself, so a close it hears about can say which side ended it. */
const closedByServer = new WeakSet<WebSocket>();

function serverClose(socket: WebSocket, code?: number, reason?: string): void {
  closedByServer.add(socket);
  socket.close(code, reason);
}

/** Which side ended a socket: this server, the peer (a close frame), or the transport (none arrived). */
function closeSide(socket: WebSocket, code: number): 'server' | 'peer' | 'transport' {
  if (closedByServer.has(socket)) return 'server';
  return code === 1006 ? 'transport' : 'peer';
}

/** Requests about a live turn: sent now or not at all, and the sender is told which. */
const LIVE_CHAT_REQUESTS: ReadonlySet<string> = new Set([
  'chat.stop_request',
  'chat.continue_request',
  'chat.tool_cancel_request',
  'chat.resume_now_request',
]);

export const CLOSE_HELLO_TIMEOUT = 4408;
export const CLOSE_BUFFER_OVERFLOW = 4413;

type ConnState = 'awaiting-hello' | 'authenticating' | 'authed' | 'daemon' | 'closed';

/** Sentinel returned by handleHello when the authenticated client is the host. */
const HOST_CONN = Symbol('daemon-connection');

export type SurfaceKind = AuthSurfaceKind;

interface ConnectedSurface {
  socket: WebSocket;
  accountId: string;
  surfaceId: string;
  surfaceKind: SurfaceKind;
  /**
   * Chats this surface is actively watching for *detail-level* events
   * (chat.message / chat.tool_call / chat.tool_result). Populated by
   * `chat.focus_change {chatId}`. State-level events (chat.spawned /
   * chat.state / chat.stopped) are always fanned out per spec/04.
   *
   * A history request adds the chatId too, so a surface that reads a chat's
   * history doesn't have to also `chat.focus_change` first.
   */
  watchedChats: Set<string>;
  /**
   * The chats the device follows on the account feed (`feed.resume` /
   * `feed.follow`, spec/03 § Account feed). Always a subset of
   * `watchedChats`; `chat.focus_change {chatId: null}` drops what the device
   * merely had open, not what it follows. Absent until the device resumes
   * the feed.
   */
  followedChats?: Set<string>;
}

/**
 * Detail-level chat events that surfaces must explicitly subscribe to via
 * `chat.focus_change`. State-level events (spawned/state/stopped) are
 * unconditionally fanned out to all account surfaces — those drive the
 * sidebar.
 */
const DETAIL_LEVEL_EVENT_TYPES = new Set<WireEvent['type']>([
  'chat.message',
  // A note to the agent is its own entry in the chat's transcript (spec/04 §
  // Notes to the agent) — only surfaces focused on the chat render it.
  'chat.note',
  'chat.message_delta',
  'chat.tool_call',
  'chat.tool_result',
  'chat.permission_request',
  // A live reset of a question's countdown (spec/02 § Questions are not
  // approvals) matters only to a surface actually drawing that countdown —
  // which means this chat's detail stream, same as the request it updates.
  'chat.permission_expiry_update',
  // Queued type-ahead (spec/04 ## Message queueing) is part of a chat's detail
  // timeline — only surfaces focused on the chat render the pending queue.
  'chat.queued',
  'chat.dequeued',
  // A published artifact is a card in the chat's transcript (spec/14
  // § Artifacts) — only surfaces focused on the chat render it.
  'chat.artifact',
  // A tool run's one-line summary labels a row of that transcript.
  'chat.tool_run_summary',
  // Where a voice hand-off stands labels its row in the same transcript.
  'chat.voice_handoff',
  // spec/14 § File browser — live updates: only a surface with this chat's
  // file browser/editor actually open needs to know its cached copy of a
  // path just went stale. Every other watching-nothing surface has nothing
  // to invalidate.
  'patch.file_changed',
  // Agent browser live view and hand-off (spec/02 § Browser — Hand-off): a
  // picture of the tab and the hand-off prompt belong to the chat's detail
  // stream — only a surface focused on the chat draws them.
  'patch.browser_view.frame',
  'patch.browser_view.status',
  'patch.browser_handoff.state',
  'patch.browser_view.clipboard',
  'patch.browser_view.form',
  // Meeting mode: the whole panel (transcript included) re-sent on every clip.
  // Only a surface watching the chat draws it.
  'meeting.state',
  // The chat's running work, whole (spec/02 § Running work).
  'chat.running',
]);

/** A chat used within this long before its host went away gets the "was offline" line. */
const OUTAGE_RELEVANCE_MS = 24 * 60 * 60 * 1000;

/** The surface id the server's own automatic Continue is sent as. */

export interface WsHubDeps {
  logger: Logger;
  /** The shared settings as a surface may see them, sent in every greeting. */
  sharedSettings?: () => WireEvent;
  /** Every live timer, sent in every greeting so a surface that reconnects is current. */
  timersSnapshot?: () => WireEvent;
  /** The glance cards held now, sent in the greeting (spec/16 § Glance cards). */
  cardsSnapshot?: () => WireEvent;
  registry: Registry;
  presence: PresenceTracker;
  hostLink: HostLink;
  /**
   * Server-side mirror of chat activity. On host-link loss the hub queries it
   * for chats that were mid-turn so it can resolve them to `errored` (their
   * turn-completion event will never arrive from the now-gone host).
   */
  chatRegistry: ChatRegistry;
  /**
   * Chat dwell-session log (`activity-log.ts`) — `patch_activity`'s sessions
   * (spec/06 § Cross-chat toolset). Recorded here, at the single point every
   * surface's focus/visibility frames pass through regardless of which host a
   * chat is on. Optional so the many unit tests that construct a bare hub
   * needn't supply one; production (`app.ts`) always does.
   */
  activity?: ActivityLog;
  /** Timings of a host going away and returning (tests shorten them). */
  hostAway?: Partial<HostAwayTimers>;
  /**
   * How long a host that is announced offline may take to come back before the
   * PTY terminal sessions on it are reported lost (spec/02 § Terminal sessions —
   * Surviving a host restart; spec/12 § Chat status). Default 120000.
   */
  terminalLossWindowMs?: number;
  /** Why a host that is down went down (`describeHostOffline`), if known. */
  hostOfflineReason?: (hostId: string) => string | undefined;
  /** A surface on a host's own host said the host is going to sleep, or is awake. */
  onHostSleep?: (hostId: string, asleep: boolean) => void;
  /** Told of each chat forced to `errored` by a host-link loss (chat completion notifier). */
  onChatLinkLost?: (chatId: string) => void;
  /**
   * Server-owned composer drafts (spec/14 § Composer, spec/15 § Composer).
   * Account-wide, not per-host — set/clear frames from a surface write
   * straight here, and the hub broadcasts every change to every OTHER
   * connected surface. Optional only so the many existing unit tests that
   * construct a bare hub and don't touch drafts don't all need one; production
   * (`app.ts`) always supplies a real store.
   */
  composerDrafts?: ComposerDraftStore;
  viewPosition?: ViewPositionStore;
  /** Each surface's last speech-engine report (spec/05 § Speech engines). */
  speechEngines?: SpeechEngineStore;
  /**
   * What each chat is holding behind a running turn. A surface that reads a
   * chat's history is told the waiting messages too, since the host announces
   * them live only.
   */
  queueTracker?: QueueTracker;
  /** The server-run message queue, when it is turned on. */
  serverQueue?: ServerQueue;
  /**
   * The chat record (spec/01 § Chat record). Answers every surface's history
   * request, whether or not the chat's host is online.
   */
  chatLogStore?: ChatLogStore;
  /** Decides what each host frame becomes in the record (spec/01 § Host outbox). */
  ingest?: HostIngest;
  /**
   * Which host runs the Manager when the Manager host is away, and the stretch of
   * the Manager's transcript the Manager host's own log is missing.
   */
  /** Server-owned new-chat drafts (spec/14 § New chat drafts). */
  newChatDrafts?: NewChatDraftStore;
  /** Server-owned areas and tasks (spec/04 § Tasks). */
  tasks?: TaskStore;
  /**
   * The files attached to unsent drafts (spec/14 & spec/15 § Composer →
   * Attachments), one store per draft kind. Their changes fan out like the
   * draft text's do. Optional for the same reason the draft stores are.
   */
  composerAttachments?: DraftAttachmentStore;
  newChatAttachments?: DraftAttachmentStore;
  /**
   * Bind the host's authenticated WS socket to the host link. Called by
   * the hello gate when a host presents a valid daemonKey. Production wires
   * `InboundHostLink.attach`; tests inject a spy. Absent → host hellos are
   * rejected (the in-process test link can't accept a real socket).
   */
  attachHost?: (socket: WebSocket, hostId: string, opts: { outboxEpoch: string }) => void;
  /** Override clock for tests (returns unix seconds). */
  nowSec?: () => number;
  /** Hello-frame timeout (override for tests). */
  helloTimeoutMs?: number;
  /** How often a surface's socket is pinged, and how long it may stay silent (override for tests). */
  surfaceKeepalive?: { pingIntervalMs: number; silenceTimeoutMs: number };
  /** ULID generator for server-side ChatId allocation. */
  idGenerator: () => string;
  /** Group 11: optional surface→server call-response relay. */
  onCallResponse?: (surfaceId: string, event: import('@patch/wire').ChatCallResponseEvent) => void;
  /**
   * Content hash of the web bundle this server serves (`assets/index-<hash>.js`)
   * — sent on `auth.ok` so a surface live-reloads when a deploy changed it
   * (spec/14 § Live updates). A getter so it can be set after the SPA is
   * mounted; returns undefined when no SPA is served.
   */
  getAppVersion?: () => string | undefined;
  /**
   * This server's own version and the host build the update channel
   * currently publishes (`host-latest.json`: its version and the os/arch
   * targets it has artifacts for), so a host that connects on an older build
   * can be told to update (host-lockstep.ts). Absent in tests that do not
   * exercise it.
   */
  serverVersion?: string;
  publishedHost?: () => { version: string; targets: string[] } | null;
  /** Whether a behind host is told to update on connect (shared `autoUpdateHosts`). Absent: yes. */
  autoUpdateHosts?: () => boolean;
}

/** A page of history when the surface does not say how many (spec/03 § Chat history). */
export const HISTORY_PAGE_DEFAULT = 100;
/** The most one page carries; a followed chat's catch-up comes in pages this size. */
export const HISTORY_PAGE_MAX = 500;

/** True when a raw first frame is JSON that says it is a hello (so a schema failure means an old client). */
function isHelloShaped(raw: Buffer): boolean {
  try {
    return (JSON.parse(raw.toString('utf8')) as { type?: unknown }).type === 'hello';
  } catch {
    return false;
  }
}

/** A refused-too-old client redials; the log hears of each surface once a minute, not every attempt. */
const TOO_OLD_LOG_INTERVAL_MS = 60_000;

export class WsHub {
  private readonly tooOldLoggedAt = new Map<string, number>();

  private logTooOld(
    key: string,
    log: { warn(obj: object, msg: string): void },
    fields: Record<string, unknown>,
  ): void {
    const now = Date.now();
    const last = this.tooOldLoggedAt.get(key);
    if (last !== undefined && now - last < TOO_OLD_LOG_INTERVAL_MS) return;
    this.tooOldLoggedAt.set(key, now);
    log.warn(fields, 'hello rejected: client too old');
  }

  /**
   * surfaceId → EVERY live socket authed as that surface.
   *
   * A surface can hold MORE THAN ONE connection at a time: the desktop app
   * opens extra windows (`/app/sidebar-window`, the tray popover) that auth
   * with the SAME surface credential. This used to be `surfaceId → conn`,
   * last-writer-wins — and that silently broke the first window: the second
   * connection evicted it from the map, then the second window's `close`
   * deleted the entry that (by then) belonged to nobody, leaving the FIRST
   * socket alive but unroutable. Its uplink still worked (`chat.input` kept
   * arriving) and heartbeats still pong'd on the socket directly, so nothing
   * on either side noticed — while every downstream event addressed to the
   * surface was dropped, and the chat sat on "Sending…" forever.
   *
   * So: a SET, fanned out to on every send, from which `close` removes only
   * the socket that actually closed.
   */
  private readonly surfaces = new Map<string, Set<ConnectedSurface>>();
  private hostStatusUnsub: (() => void) | null = null;
  private statusUnsub: (() => void) | null = null;
  private hostEventUnsub: (() => void) | null = null;
  private composerDraftsUnsub: (() => void) | null = null;
  private viewPositionUnsub: (() => void) | null = null;
  private newChatDraftsUnsub: (() => void) | null = null;
  private tasksUnsub: (() => void) | null = null;
  private composerAttachmentsUnsub: (() => void) | null = null;
  private newChatAttachmentsUnsub: (() => void) | null = null;
  /**
   * The last `host.host` self-description each host reported, keyed by
   * hostId. A host emits it on link auth, so a surface that connects LATER
   * never sees it live — the server caches it and replays it inside the
   * `auth.ok` greeting so the Hosts list renders from the greeting alone
   * (spec/03 § Control → `auth.ok`).
   */
  private readonly lastHostReport = new Map<string, HostInfoEvent>();
  /**
   * The last `host.account` per (hostId, backendId). Keyed per BACKEND, not
   * per host: a host can be connected on one backend and logged out on
   * another, and collapsing them would lose exactly the distinction Settings
   * has to show (spec/10 § Backend credentials).
   */
  private readonly lastAccountReport = new Map<string, Map<string, HostAccountEvent>>();
  /** ms-epoch each host's link was last seen; survives the link dropping. */
  private readonly hostLastSeenAt = new Map<string, number>();
  /**
   * The last folder registry each host published (`folders.list` /
   * `folders.updated` carry the COMPLETE list). Replayed to a surface in its
   * greeting so the picker is populated from the connect alone.
   */
  private readonly lastFolderList = new Map<string, FoldersListEvent>();
  /**
   * The voice calls live on each host, `hostId → sessionId → call` (spec/07 §
   * A call can move between devices). The server is the record of which calls
   * exist: kept from each host's `voice.call` changes and replaced by its
   * `voice.calls` snapshot on every link (re)connect, and a host that goes
   * offline takes its calls with it. Every surface gets the whole set in its
   * greeting, so a call-in-progress strip never outlives the call because one
   * `active: false` was missed.
   */
  private readonly liveCalls = new Map<string, Map<string, VoiceCallsEvent['calls'][number]>>();
  /**
   * Calls a surface has ended, `sessionId → hostId`, until the host stops
   * reporting them (spec/07 § Ending a call). The server's record of the end:
   * a host that was unreachable, or re-announces the call in a snapshot, is told
   * again, and the call never reappears on a surface.
   */
  private readonly endedCalls = new Map<string, string>();
  /**
   * The last Claude Code settings + memory snapshot each host published
   * (`claude_settings.list` / `claude_settings.updated` carry the COMPLETE
   * state). Replayed to a surface in its greeting, same reasoning as
   * `lastFolderList`.
   */
  private readonly lastClaudeSettings = new Map<string, ClaudeSettingsListEvent>();
  /**
   * Which host each live terminal session's shell is running on —
   * `sessionId → hostId`, stamped from `patch.terminal.open` (the only
   * terminal frame that carries a `hostId`; spec/03 § Terminal sessions).
   *
   * Every later frame for that session (`input`, `signal`, `close`) names only
   * the `sessionId`, so without this table the host link falls through to the
   * account-default host and the keystrokes land on whichever host
   * attached last — a shell opened on host A becomes unreachable the moment a
   * second host is online. Routing is by SESSION, not by "whatever the link
   * points at". NO FALLBACK: a session id we have never seen is refused.
   */
  private readonly terminalSessionHost = new Map<string, string>();
  /** `sessionId → surfaceId` that opened it, so a dead host can tell that surface its shell is gone. */
  private readonly terminalSessionSurface = new Map<string, string>();
  /** Per host: the timer that reports its terminal sessions lost if it does not return. */
  private readonly terminalLossTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * The host-search counterpart of `terminalSessionHost` — `searchId →
   * hostId`, stamped from `patch.host_search.request` (the only host-search
   * frame that carries a `hostId`). `patch.host_search.cancel` names only
   * the `searchId`, so without this it could not be routed. NO FALLBACK: an
   * unknown `searchId` is refused rather than guessed at.
   */
  private readonly hostSearchHost = new Map<string, string>();
  /**
   * Build the host reported on its last successful hello (spec/11 § Version
   * reporting). The host has no presence record, and we deliberately KEEP this
   * after the link drops so the update panel can still name the build that went
   * offline instead of showing a blank.
   */
  private hostBuild: ClientBuildInfo | null = null;
  /** Every host that has said hello, with the version it stated (host-lockstep.ts). */
  private readonly connectedHosts = new Map<
    string,
    { socket: WebSocket; version: string; log: Logger }
  >();
  /** The published host build the last recheck saw; undefined before the first. */
  private lastPublishedHost: string | null | undefined = undefined;

  /** The host's last-reported build, or null if it has never linked. */
  getHostBuild(): ClientBuildInfo | null {
    return this.hostBuild;
  }

  /**
   * Every host id in the registry — ANY number of hosts (spec/01 § "a relay
   * for any number of hosts"). Callers must already handle N.
   */
  private registeredHostIds(): string[] {
    // Single source of truth with the host-addressing gate: a revoked host
    // is not registered, so it must not appear in the roster either — otherwise
    // a surface renders a host whose every frame is refused.
    const ids = this.deps.registry.listedHostIds();
    // A link can be attached before (or without) a registry record in dev and
    // test bring-ups. It is still a real host with a real id, and a surface
    // must see it in the roster — otherwise the host it is talking to is
    // absent from its own Hosts list.
    for (const linked of this.deps.hostLink.onlineHostIds()) {
      if (!ids.includes(linked)) ids.push(linked);
    }
    return ids;
  }

  /**
   * The Manager host (spec/06). Exactly one host holds it: the
   * registry's explicit choice, else the first registered host.
   */
  private managerHostId(): string | null {
    return this.deps.registry.managerHostId() ?? this.registeredHostIds()[0] ?? null;
  }

  /**
   * Apply the SERVER-owned fields to a host's self-description before it
   * reaches a surface: the user-editable name (`host.rename` is surface →
   * server) and whether it runs the Manager. The registry is the authority
   * for both, so exactly one host can claim the Manager and a rename survives the
   * host restarting.
   */
  private withServerOwnedHostFields(event: HostInfoEvent): HostInfoEvent {
    const name = this.deps.registry.hostName(event.hostId);
    return {
      ...event,
      ...(name !== undefined ? { hostName: name } : {}),
      runsManager: this.managerHostId() === event.hostId,
    };
  }

  /**
   * The `auth.ok` host roster: EVERY registered host with its presence and the
   * server's cached reports about it. A host that has never spoken gets
   * `host: null` and no accounts — the server says what it knows and does not
   * invent a description for a host it has not heard from.
   */
  /**
   * The same roster the greeting carries, for `GET /api/hosts` (spec/01
   * § Endpoints). One source of truth: a REST caller and a connecting surface
   * must never be told different things about which hosts exist.
   */
  hosts(): AuthOkHost[] {
    return this.hostRoster();
  }

  /** What a host last reported for one backend's accounts, or undefined if it has not. */
  accountReport(hostId: string, backendId: string): HostAccountEvent | undefined {
    return this.lastAccountReport.get(hostId)?.get(backendId);
  }

  /**
   * Where the server can reach `hostId`'s own audio WSS to relay a voice
   * session for a chat that lives there (`audio-relay.ts`). `undefined` when
   * this host has never reported in — there is nothing to relay to yet.
   */
  audioRelayHost(hostId: string): string | undefined {
    return this.lastHostReport.get(hostId)?.audioRelayHost;
  }

  /** Component ids `hostId` last reported it offers, or undefined if it has not reported. */
  offeredComponents(hostId: string): string[] | undefined {
    return this.lastHostReport.get(hostId)?.components.map((c) => c.id);
  }

  /** Has `hostId` declared it hands script fires their trigger event (spec/08)? */
  takesScriptPayload(hostId: string): boolean {
    return this.lastHostReport.get(hostId)?.scriptPayload === true;
  }

  private hostRoster(): AuthOkHost[] {
    return this.registeredHostIds().map((hostId) => {
      const cachedRaw = this.lastHostReport.get(hostId);
      const cached = cachedRaw ? this.withServerOwnedHostFields(cachedRaw) : undefined;
      // Strip the wire envelope; the greeting carries the payload.
      const { type: _envelope, ...host } = cached ?? { type: 'host.host' as const };
      void _envelope;
      const accounts = [...(this.lastAccountReport.get(hostId)?.values() ?? [])].map((a) => {
        const { type: _accountEnvelope, ...rest } = a;
        void _accountEnvelope;
        return rest;
      });
      return {
        hostId,
        online: this.deps.hostLink.isOnline(hostId),
        lastSeenAt: this.hostLastSeenAt.get(hostId) ?? null,
        host: cached ? (host as Omit<HostInfoEvent, 'type'>) : null,
        registeredName: this.deps.registry.hostName(hostId) ?? null,
        accounts: accounts as Omit<HostAccountEvent, 'type'>[],
      };
    });
  }

  /** Whether each host is away: the only owner of that answer (host-away.ts). */
  private readonly hostAway: HostAway;
  /** The chats a host's outage touched, which the host is told of when it is back. */
  private readonly outageChats = new Map<string, Set<string>>();

  /** Hosts whose socket is being replaced by a new one right now (see the offline handler). */
  private readonly replacingHosts = new Set<string>();

  /**
   * Run a deliberate disconnect (revoke, remove) so the host's offline is
   * announced at once: unlike a network blip, it is not coming straight back.
   */
  disconnectHostNow<T>(hostId: string, fn: () => T): T {
    this.replacingHosts.add(hostId);
    try {
      return fn();
    } finally {
      this.replacingHosts.delete(hostId);
    }
  }

  /** Every live call on the account, as the `voice.calls` a surface replaces its list with. */
  private voiceCallsSnapshot(): WireEvent {
    return {
      type: 'voice.calls',
      calls: [...this.liveCalls.values()].flatMap((calls) => [...calls.values()]),
    };
  }

  /**
   * A surface ended a call (spec/07 § Ending a call): record it, drop the call
   * from the live set, tell its host to end the session at once, and answer the
   * surface. A call no host holds (already over) is only answered.
   */
  private endCall(
    conn: ConnectedSurface,
    event: Extract<WireEvent, { type: 'voice.end_call_request' }>,
  ): void {
    this.recordCallEnd(conn.surfaceId, event);
    conn.socket.send(
      encode({ type: 'voice.call_ended', requestId: event.requestId, sessionId: event.sessionId }),
    );
  }

  /**
   * Record a call's end and tell its host to end the session at once. The same
   * for a surface's socket frame and for a closing page's keepalive request
   * (`POST /api/voice/end`), which has no socket to answer on.
   */
  recordCallEnd(
    surfaceId: string,
    event: Extract<WireEvent, { type: 'voice.end_call_request' }>,
  ): void {
    for (const [hostId, calls] of this.liveCalls) {
      if (!calls.delete(event.sessionId)) continue;
      this.endedCalls.set(event.sessionId, hostId);
      this.deps.hostLink.sendTo(hostId, surfaceId, event);
      this.sendToAll(this.voiceCallsSnapshot());
      return;
    }
    // Not live here (yet): a call ended or failed while it was connecting, whose
    // host may have opened it or still be opening it. The chat's host is told
    // all the same, and the end is kept, so the call is refused from the live set
    // and its host told again if it announces it later. A session the host never
    // had is nothing to it, and its next `voice.calls` clears the record.
    if (this.endedCalls.has(event.sessionId)) return;
    const hostId = this.deps.chatRegistry.get(event.chatId)?.hostId;
    if (hostId === undefined) return;
    this.endedCalls.set(event.sessionId, hostId);
    this.deps.hostLink.sendTo(hostId, surfaceId, event);
  }

  /** Forget a host's calls and tell every surface, if it held any. */
  private endCallsOnHost(hostId: string): void {
    const had = (this.liveCalls.get(hostId)?.size ?? 0) > 0;
    this.liveCalls.delete(hostId);
    for (const [sessionId, owner] of this.endedCalls)
      if (owner === hostId) this.endedCalls.delete(sessionId);
    if (had) this.sendToAll(this.voiceCallsSnapshot());
  }

  private hostOfflineEvent(hostId: string): WireEvent {
    const reason = this.deps.hostOfflineReason?.(hostId);
    return { type: 'host.offline', hostId, ...(reason !== undefined ? { reason } : {}) };
  }

  /**
   * A host went away for good (removed, or offline past the window): its shells
   * are gone. Drop the routes AND tell each owning surface, loudly — otherwise the
   * drawer keeps showing a live prompt, swallows typed commands, and only
   * says `no terminal session` once a keystroke is refused. NO FALLBACK.
   */
  private endTerminalSessionsOnHost(hostId: string): void {
    for (const [sessionId, host] of [...this.terminalSessionHost.entries()]) {
      if (host !== hostId) continue;
      this.terminalSessionHost.delete(sessionId);
      const surfaceId = this.terminalSessionSurface.get(sessionId);
      this.terminalSessionSurface.delete(sessionId);
      if (surfaceId !== undefined) {
        this.sendToSurface(surfaceId, {
          type: 'patch.terminal.exit',
          sessionId,
          code: null,
          reason: 'daemon_shutdown',
        });
      }
    }
  }

  private armTerminalLossTimer(hostId: string): void {
    const hasSessions = [...this.terminalSessionHost.values()].some((host) => host === hostId);
    if (!hasSessions) return;
    clearTimeout(this.terminalLossTimers.get(hostId));
    const timer = setTimeout(() => {
      this.terminalLossTimers.delete(hostId);
      this.endTerminalSessionsOnHost(hostId);
    }, this.deps.terminalLossWindowMs ?? 120_000);
    timer.unref?.();
    this.terminalLossTimers.set(hostId, timer);
  }

  /** Tell every surface and host a host's status changed; on offline, resolve what died with it. */
  /**
   * Stops and queue operations sent to a host, per host, that nothing has answered:
   * a host that speaks afterwards got them; one found to be away without having
   * spoken may not have, and each sender is told (spec/12 § Host offline).
   */
  private readonly liveSent = new Map<
    string,
    Array<{ surfaceId: string; chatId: string; at: number }>
  >();

  private reportUnansweredRequests(hostId: string): void {
    const list = this.liveSent.get(hostId) ?? [];
    this.liveSent.delete(hostId);
    const cutoff = Date.now() - 60_000;
    for (const sent of list) {
      if (sent.at < cutoff) continue;
      this.sendToConns(sent.surfaceId, {
        type: 'chat.error',
        chatId: sent.chatId,
        error: {
          code: 'daemon_unavailable',
          message:
            "This chat's host stopped answering, so your last stop or change may not have reached it. Check the chat and try again.",
        },
        seq: OUT_OF_BAND_SEQ,
      });
    }
  }

  private announceHostStatus(hostId: string, status: 'online' | 'offline'): void {
    const ev: WireEvent =
      status === 'online' ? { type: 'host.online', hostId } : this.hostOfflineEvent(hostId);
    for (const conn of this.allConns()) {
      conn.socket.send(encode(ev));
    }
    // Hosts need the roster too: an agent's cross-chat call naming another
    // host has to fail INSIDE the turn when that host is down (spec/03
    // § Cross-chat tools), which means the calling host must know it is
    // down without asking.
    for (const otherId of this.deps.hostLink.onlineHostIds()) {
      if (otherId === hostId) continue;
      this.deps.hostLink.sendTo(otherId, 'presence', ev);
    }
    if (status !== 'offline') return;
    // The host sends its non-empty lists again on return, so an empty one must not linger here.
    for (const chatId of this.running.keys()) {
      if (this.deps.chatRegistry.get(chatId)?.hostId === hostId) this.running.delete(chatId);
    }
    this.reportUnansweredRequests(hostId);
    // A call's audio runs on its host, so a host gone offline has no calls.
    this.endCallsOnHost(hostId);
    // A terminal's shell runs under its own runner and outlives a host restart
    // (spec/02 § Host restarts), so its route stays and surfaces are told
    // nothing while the host is away. The host's reattach report is what they
    // see when it returns; only a host that has not returned within the window
    // has its sessions reported lost.
    this.armTerminalLossTimer(hostId);
    // Same reasoning for a search mid-walk on that host — it died with
    // the host, and a cancel for it would otherwise route nowhere.
    for (const [searchId, host] of this.hostSearchHost.entries()) {
      if (host === hostId) this.hostSearchHost.delete(searchId);
    }
  }

  /** Each chat's latest `chat.running`, for the surface that opens it later. Absent means nothing is running. */
  private readonly running = new Map<string, Extract<WireEvent, { type: 'chat.running' }>>();

  /**
   * Answer a page of a chat's record (spec/03 § Chat history): the entries,
   * every request still open on the chat, its waiting messages, then what the
   * chat has running and its list entry, so a surface that reloads
   * draws exactly what a live one shows.
   */
  private sendHistory(
    conn: ConnectedSurface,
    ask: {
      requestId: string;
      chatId: string;
      branchId?: string;
      after?: number;
      before?: number;
      limit?: number;
    },
  ): void {
    const store = this.deps.chatLogStore;
    if (!store) return;
    const row = this.deps.chatRegistry.get(ask.chatId);
    // Every track is laid out from the record, a side branch's included
    // (spec/04 § Branching): absent means the chat's active branch.
    const branches = row?.branches ?? [];
    const activeBranchId = row?.activeBranchId ?? undefined;
    const branchId = ask.branchId ?? activeBranchId;
    const page = store.page(ask.chatId, {
      ...(ask.after !== undefined ? { after: ask.after } : {}),
      ...(ask.before !== undefined ? { before: ask.before } : {}),
      limit: ask.limit ?? HISTORY_PAGE_DEFAULT,
      ...(branchId !== undefined ? { track: { branches, branchId } } : {}),
    });
    // An approval is open only while the chat is waiting on it; a question
    // stays open until it is answered, whatever became of the turn. Each is
    // sent with the track it was raised on.
    const waiting = row?.chatStatus?.state === 'waiting_for_user';
    const pending = store
      .openRequests(ask.chatId)
      .filter(
        (r) =>
          waiting || (r.type === 'chat.permission_request' && r.request.tool === QUESTION_TOOL),
      )
      .filter(
        (r) =>
          r.type !== 'chat.permission_request' ||
          branchId === undefined ||
          (r.branchId ?? activeBranchId) === branchId,
      );
    conn.socket.send(
      encode({
        type: 'chat.history',
        requestId: ask.requestId,
        chatId: ask.chatId,
        ...(ask.branchId !== undefined ? { branchId: ask.branchId } : {}),
        entries: page.entries,
        more: page.more,
        through: page.through,
        pending,
        queued: this.deps.queueTracker?.snapshot(ask.chatId) ?? [],
        turnEnds: page.turnEnds,
      }),
    );
    conn.socket.send(
      encode(
        this.running.get(ask.chatId) ?? { type: 'chat.running', chatId: ask.chatId, items: [] },
      ),
    );
    // The chat's branch graph comes with its history, so a surface learns its
    // tracks without asking (spec/04 § Branching).
    if (row !== undefined && activeBranchId !== undefined && branches.length > 0) {
      conn.socket.send(
        encode({ type: 'chat.branches', chatId: ask.chatId, activeBranchId, branches }),
      );
    }
  }

  /**
   * A device follows these chats: their entries flow to it, and it is caught
   * up on each. A chat it holds nothing of gets its last screen rather than
   * its first entries (spec/05 § Loading: a chat opens on its last screen).
   */
  private follow(conn: ConnectedSurface, follow: readonly FeedFollow[]): void {
    for (const f of follow) {
      const holdsNothing = f.after < 0 && f.branchId === undefined;
      this.watchFromHistory(
        conn,
        {
          requestId: holdsNothing ? FEED_LAST_SCREEN_REQUEST_ID : FEED_CATCH_UP_REQUEST_ID,
          chatId: f.chatId,
          ...(f.branchId !== undefined ? { branchId: f.branchId } : {}),
          ...(holdsNothing
            ? { limit: HISTORY_PAGE_DEFAULT }
            : { after: f.after, limit: HISTORY_PAGE_MAX }),
        },
        // Unfollowed while its record was being read: nothing to start.
        () => conn.followedChats === undefined || conn.followedChats.has(f.chatId),
      );
    }
  }

  /**
   * Start watching a chat and send its history, together: once the chat's
   * record is held in memory (`ChatLogStore.warm`, read off the event loop),
   * the watch and the history page start in the same tick, so every entry is
   * either in the page or sent live after it, never both and never neither.
   */
  private watchFromHistory(
    conn: ConnectedSurface,
    ask: Parameters<WsHub['sendHistory']>[1],
    stillWanted: () => boolean = () => true,
  ): void {
    const store = this.deps.chatLogStore;
    const start = (): void => {
      if (conn.socket.readyState !== conn.socket.OPEN || !stillWanted()) return;
      conn.watchedChats.add(ask.chatId);
      this.sendHistory(conn, ask);
    };
    if (!store) return start();
    void store.warm(ask.chatId).then(start);
  }

  /** Send a `chat.state` the server itself produced to every surface. */
  broadcastChatState(event: Extract<WireEvent, { type: 'chat.state' }>): void {
    const wire = encode(event);
    for (const conn of this.allConns()) conn.socket.send(wire);
  }

  /** The label the server's own sends to a host carry, in place of a surface's. */
  private readonly serverSurfaceId = `server-${randomUUID()}`;

  /**
   * Relay a Continue to the chat's host: only for a chat the server reads as
   * Failed (the failure row's Continue). The host decides
   * from its own state; the server keeps no record of having asked.
   */
  forwardContinue(chatId: string, surfaceId: string): boolean {
    const row = this.deps.chatRegistry.get(chatId);
    const state = row?.chatStatus?.state;
    if (state !== 'failed') {
      this.deps.logger.info({ chatId, state }, 'continue: the chat has not failed; dropped');
      return false;
    }
    const event = { type: 'chat.continue_request', chatId } as const;
    if (surfaceId === this.serverSurfaceId && row?.hostId !== undefined) {
      this.deps.hostLink.sendTo(row.hostId, surfaceId, event);
    } else {
      this.deps.hostLink.send(surfaceId, event);
    }
    return true;
  }

  constructor(private readonly deps: WsHubDeps) {
    this.hostAway = new HostAway({
      timers: deps.hostAway,
      isLinkUp: (hostId) => deps.hostLink.isOnline(hostId),
      hostIds: () => this.registeredHostIds(),
      announce: (hostId, status) => this.announceHostStatus(hostId, status),
      away: (hostId, kind) => this.markChatsAway(hostId, kind),
    });
    deps.chatRegistry.setHostAway((hostId) => {
      const away = this.hostAway.awayOf(hostId);
      return away && { ...away, hostName: deps.registry.hostLabel(hostId) };
    });
    this.hostAway.start();
    // A status change a fact made on its own (a turn boundary, a question) has
    // no host frame to carry it: the server sends its own (spec/12 § Chat status).
    this.statusUnsub = deps.chatRegistry.onStatusChange((event) => this.broadcastChatState(event));
    // Pipe host → surfaces.
    this.hostEventUnsub = deps.hostLink.onEvent((event, from) => this.onHostEvent(event, from));
    // Presence names the host it describes: the link tells us WHICH host
    // changed, so a surface can never mistake one host going offline for
    // another's. NO unaddressed presence frame is ever sent.
    this.hostStatusUnsub = deps.hostLink.onHostStatus((hostId, status) => {
      if (status === 'online') {
        this.hostLastSeenAt.set(hostId, Date.now());
        // Back inside the window: its PTY sessions are still there.
        clearTimeout(this.terminalLossTimers.get(hostId));
        this.terminalLossTimers.delete(hostId);
      }
      // A NEW process taking over the same hostId (its predecessor's socket
      // never closed) is a restart: the old process's turns died with it, so
      // they resolve now. Only a plain link drop might come straight back.
      this.hostAway.linkChanged(hostId, status, this.replacingHosts.has(hostId));
    });
    // Composer drafts are account-wide, not per-host (spec/14 § Composer):
    // every change — from a surface's own `composer_draft.set`/`clear`, or
    // from the chat-delete REST route clearing one server-side — fans out to
    // EVERY connected surface, including the one that sent it (harmless: it
    // already has this exact text, and re-applying is idempotent).
    this.composerDraftsUnsub =
      deps.composerDrafts?.onChange((change) => {
        const event: WireEvent =
          change.type === 'set'
            ? {
                type: 'composer_draft.updated',
                chatId: change.chatId,
                text: change.text,
                updatedAt: change.updatedAt,
              }
            : {
                type: 'composer_draft.cleared',
                chatId: change.chatId,
                updatedAt: change.updatedAt,
              };
        this.sendToAll(event);
      }) ?? null;
    // View position (spec/05 § Handover): account-wide, fanned out to everyone.
    this.viewPositionUnsub =
      deps.viewPosition?.onChange((p) => {
        this.sendToAll({ type: 'view_position.updated', ...p });
      }) ?? null;
    // Tasks: the whole open list to everyone after every change.
    this.tasksUnsub =
      deps.tasks?.onChange(() => {
        if (deps.tasks) this.sendToAll(deps.tasks.state());
      }) ?? null;
    // New-chat drafts: same account-wide fan-out.
    this.newChatDraftsUnsub =
      deps.newChatDrafts?.onChange((change) => {
        let event: WireEvent;
        if (change.type === 'set') {
          const { updatedAt, ...draft } = change.draft;
          event = { type: 'new_chat_draft.updated', draft, updatedAt };
        } else {
          event = { type: 'new_chat_draft.removed', id: change.id, updatedAt: change.updatedAt };
        }
        this.sendToAll(event);
      }) ?? null;
    // Draft attachments: same account-wide fan-out, the whole current list
    // each time (an empty list means the draft holds none).
    this.composerAttachmentsUnsub =
      deps.composerAttachments?.onChange((c) => {
        this.sendToAll({
          type: 'composer_draft.attachments_changed',
          chatId: c.key,
          attachments: c.attachments,
          updatedAt: c.updatedAt,
        });
      }) ?? null;
    this.newChatAttachmentsUnsub =
      deps.newChatAttachments?.onChange((c) => {
        this.sendToAll({
          type: 'new_chat_draft.attachments_changed',
          id: c.key,
          attachments: c.attachments,
          updatedAt: c.updatedAt,
        });
      }) ?? null;
  }

  /** The chats of an away host read Host restarting or Host offline (spec/12 § Chat status). */
  private markChatsAway(hostId: string, kind: HostAwayKind): void {
    if (kind === 'restarting') {
      for (const event of this.deps.chatRegistry.hostAwayChanged(hostId)) {
        this.broadcastChatState(event);
      }
      return;
    }
    const midTurn = this.deps.chatRegistry.midTurnChatIds(hostId);
    for (const chatId of midTurn) this.deps.onChatLinkLost?.(chatId);
    const touched = this.outageChats.get(hostId) ?? new Set<string>();
    for (const chatId of this.deps.chatRegistry.chatsTouchedByOutage(
      hostId,
      Date.now() - OUTAGE_RELEVANCE_MS,
    )) {
      touched.add(chatId);
    }
    this.outageChats.set(hostId, touched);
    const changed = this.deps.chatRegistry.hostAwayChanged(hostId);
    for (const event of changed) this.broadcastChatState(event);
    if (changed.length > 0) {
      this.deps.logger.warn(
        { hostId, chats: changed.length, midTurn },
        'host went silent; its chats read host offline',
      );
    }
  }

  /**
   * The host is back and has stated everything it holds (its complete snapshot): each chat its outage touched
   * gets one quiet line in its record saying how long the host was gone. The
   * host writes it, as it writes every entry of the record.
   */
  private recordHostReturn(hostId: string): void {
    const span = this.hostAway.takeReturn(hostId);
    const chats = this.outageChats.get(hostId);
    this.outageChats.delete(hostId);
    if (!span || !chats) return;
    const hostName =
      this.deps.registry.hostName(hostId) ?? this.lastHostReport.get(hostId)?.hostName;
    if (!hostName) {
      this.deps.logger.error(
        { hostId },
        'host was offline: the host has no name, line not written',
      );
      return;
    }
    for (const chatId of chats) {
      this.deps.hostLink.sendTo(hostId, 'server', {
        type: 'chat.host_offline_span',
        chatId,
        hostName,
        from: span.from,
        to: span.to,
      });
    }
  }

  register(app: FastifyInstance): void {
    app.get('/ws', { websocket: true }, (socket, req) => {
      // Unreachable: Fastify always generates a request id (genReqId), so
      // req.id is never undefined in practice. Defensive fallback only.
      /* v8 ignore next */
      this.onConnect(socket, req.id ?? 'unknown');
    });
  }

  /** Drop all upstream subscriptions (test cleanup). */
  shutdown(restartTarget: string | null = null): void {
    this.hostAway.stop();

    for (const t of this.terminalLossTimers.values()) clearTimeout(t);
    this.terminalLossTimers.clear();
    this.hostEventUnsub?.();
    this.hostStatusUnsub?.();
    this.statusUnsub?.();
    this.composerDraftsUnsub?.();
    this.viewPositionUnsub?.();
    this.newChatDraftsUnsub?.();
    this.tasksUnsub?.();
    this.composerAttachmentsUnsub?.();
    this.newChatAttachmentsUnsub?.();
    for (const conn of this.allConns()) {
      try {
        serverClose(conn.socket, CLOSE_SERVER_RESTARTING, restartingReason(restartTarget));
      } catch {
        // ignore — socket already gone
        // (intentional swallow during teardown only)
      }
    }
    this.surfaces.clear();
  }

  // ---- surface socket registry ----

  /** Every live surface socket, across every surfaceId. */
  private *allConns(): Generator<ConnectedSurface> {
    for (const conns of this.surfaces.values()) yield* conns;
  }

  /** Live sockets for one surface (a snapshot — safe to send while iterating). */
  private connsFor(surfaceId: string): ConnectedSurface[] {
    const conns = this.surfaces.get(surfaceId);
    return conns ? [...conns] : [];
  }

  /** Note a device was heard from. A time that cannot be saved is logged, never thrown. */
  private noteSeen(surfaceId: string): void {
    const unsaved = this.deps.registry.touchSurface(surfaceId);
    if (unsaved) {
      this.deps.logger.error(
        { surfaceId, err: unsaved.message },
        'ws-hub: could not save when this device was last used',
      );
    }
  }

  private addConn(conn: ConnectedSurface): void {
    let conns = this.surfaces.get(conn.surfaceId);
    if (!conns) {
      conns = new Set();
      this.surfaces.set(conn.surfaceId, conns);
    }
    conns.add(conn);
  }

  /** Remove one socket. Returns true when it was the surface's LAST one. */
  private removeConn(conn: ConnectedSurface): boolean {
    const conns = this.surfaces.get(conn.surfaceId);
    if (!conns) return false;
    conns.delete(conn);
    if (conns.size > 0) return false;
    this.surfaces.delete(conn.surfaceId);
    return true;
  }

  /**
   * Send to every live socket of one surface. Returns the number reached — 0
   * means the surface is genuinely gone (its windows all closed), which is the
   * only case in which an addressed event may be dropped.
   */
  private sendToConns(surfaceId: string, event: WireEvent): number {
    const conns = this.connsFor(surfaceId);
    if (conns.length === 0) return 0;
    const wire = encode(event);
    let sent = 0;
    for (const conn of conns) {
      try {
        conn.socket.send(wire);
        sent++;
      } catch (err) {
        this.deps.logger.error(
          { err: (err as Error).message, type: event.type, surfaceId },
          'failed to send addressed event to surface socket',
        );
      }
    }
    return sent;
  }

  // ---- connection lifecycle ----

  /**
   * A surface's connection can die without a close (a phone that left the
   * network, a laptop that slept): ping it, and drop it once it stops answering.
   * Left open, it held every frame sent to it and the surface read as connected
   * for as long as TCP took to notice, which behind a proxy is never. Every
   * client's WebSocket stack answers a ping itself, in the background too.
   */
  private keepSurfaceAlive(socket: WebSocket, conn: ConnectedSurface, log: Logger): void {
    const { pingIntervalMs, silenceTimeoutMs } = this.deps.surfaceKeepalive ?? {
      pingIntervalMs: SURFACE_PING_INTERVAL_MS,
      silenceTimeoutMs: SURFACE_SILENCE_TIMEOUT_MS,
    };
    let lastAlive = Date.now();
    const alive = (): void => {
      lastAlive = Date.now();
    };
    const timer = setInterval(() => {
      if (Date.now() - lastAlive > silenceTimeoutMs) {
        log.warn(
          { surfaceId: conn.surfaceId, silentMs: Date.now() - lastAlive },
          'surface silent; dropping its socket',
        );
        clearInterval(timer);
        socket.terminate();
        return;
      }
      try {
        socket.ping();
      } catch (err) {
        log.warn({ err: (err as Error).message }, 'surface ping failed');
      }
    }, pingIntervalMs);
    timer.unref();
    socket.on('pong', alive);
    socket.on('message', alive);
    socket.once('close', () => clearInterval(timer));
  }

  private onConnect(socket: WebSocket, reqId: string): void {
    const log = this.deps.logger.child({ reqId });
    log.info({}, 'ws connect');

    let state: ConnState = 'awaiting-hello';
    let authed: ConnectedSurface | null = null;
    const pending: WireEvent[] = [];

    const helloTimer = setTimeout(() => {
      // Unreachable: the hello frame handler always calls clearTimeout(
      // helloTimer) synchronously before any await, so this timer callback
      // only ever fires while state is still 'awaiting-hello'. Defensive
      // guard against a future refactor reordering that.
      /* v8 ignore next */
      if (state !== 'awaiting-hello') return;
      log.warn({}, 'ws hello timeout');
      // NOT auth.revoked — a hello timeout is transient, not a revocation. A
      // well-built client treats auth.revoked as "wipe credential + re-pair",
      // so sending it here would trigger a destructive re-pair loop. The close
      // code (4408) already signals the timeout distinctly.
      state = 'closed';
      serverClose(socket, CLOSE_HELLO_TIMEOUT, 'hello timeout');
    }, this.deps.helloTimeoutMs ?? HELLO_TIMEOUT_MS);

    const closeOnce = (code: number, reason: string): void => {
      // Unreachable: every 'message' handler branch that calls closeOnce
      // returns immediately afterward, and the handler's own top-of-function
      // `if (state === 'closed') return;` guard (below) already prevents any
      // later message from reaching closeOnce a second time on this
      // connection. Defensive idempotency guard, not a live branch today.
      /* v8 ignore next */
      if (state === 'closed') return;
      state = 'closed';
      try {
        serverClose(socket, code, reason);
      } catch {
        // ignore
      }
    };

    // A surface can be newer than this server (a phone OTA the server has not
    // restarted into): what it added is read past, said once per connection.
    const reader = new IngressReader(log, {});
    socket.on('message', (raw: WebSocket.RawData) => {
      if (state === 'closed') return;
      // Host socket: the InboundHostLink owns inbound frames (it attached
      // its own `message` listener). The hub stays out of the way — including
      // skipping decode, since the link decodes for itself.
      if (state === 'daemon') return;

      const buf = Array.isArray(raw) ? Buffer.concat(raw) : (raw as Buffer);
      let event: WireEvent;
      try {
        const read = reader.read(buf);
        if (read === null) return;
        event = read;
      } catch (err) {
        const reason = (err as Error).message;
        // A first frame that claims to be a hello but fails the schema is a
        // client older than the protocol: tell it to update, not that it is broken.
        if (state === 'awaiting-hello' && isHelloShaped(buf)) {
          this.logTooOld('unauthenticated', log, { why: reason });
          closeOnce(CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
          return;
        }
        log.warn({ err: reason }, 'ws decode error');
        // Name the offending field and value back to the sender before closing.
        // A frame refused with a bare close code is indistinguishable from an
        // edit that did not save (spec/03 § Host events, unhappy paths).
        if (authed) {
          try {
            this.sendControlError(authed, 'invalid_frame', reason);
          } catch {
            // ignore — closing anyway
          }
        }
        closeOnce(CLOSE_BAD_FRAME, 'malformed frame');
        return;
      }

      if (state === 'awaiting-hello') {
        if (event.type !== 'hello') {
          log.warn({ type: event.type }, 'ws first frame not hello');
          closeOnce(CLOSE_AUTH_FAILED, 'expected hello');
          return;
        }
        clearTimeout(helloTimer);
        state = 'authenticating';
        // Auth verification is async; close on failure.
        void this.handleHello(socket, event, log)
          .then((conn) => {
            if (state !== 'authenticating') {
              // socket already closed (e.g. timeout, error) — drop result. If
              // the hello had gone on to register a surface, the close handler
              // missed it (it ran first): undo that here, or the surface reads
              // as online for ever.
              if (conn && conn !== HOST_CONN && this.removeConn(conn)) {
                this.deps.presence.offline(conn.accountId, conn.surfaceId);
              }
              return;
            }
            if (!conn) {
              // handleHello already closed the socket
              state = 'closed';
              pending.length = 0;
              return;
            }
            if (conn === HOST_CONN) {
              // Host authenticated. The InboundHostLink now owns this
              // socket (message/close/error). The hub must not interpret
              // frames as surface events — drop anything buffered pre-auth.
              state = 'daemon';
              pending.length = 0;
              return;
            }
            authed = conn;
            state = 'authed';
            this.keepSurfaceAlive(socket, conn, log);
            // Drain buffered frames in arrival order.
            const drained = pending.splice(0, pending.length);
            for (const buffered of drained) {
              if (state !== 'authed') break;
              this.handleSurfaceEvent(conn, buffered, log);
            }
          })
          .catch((err: unknown) => {
            log.warn({ err: (err as Error).message }, 'handleHello rejected');
            if (state === 'authenticating') {
              state = 'closed';
              pending.length = 0;
              // NOT auth.revoked — an unexpected auth-handling error (e.g. a
              // malformed token that threw) is not a revocation. The close code
              // (4401) already signals auth failure; sending auth.revoked would
              // make a client wipe its credential and force re-pair.
              try {
                serverClose(socket, CLOSE_AUTH_FAILED, 'auth error');
              } catch {
                // ignore
              }
            }
          });
        return;
      }

      if (state === 'authenticating') {
        if (pending.length >= AUTH_BUFFER_LIMIT) {
          log.warn({ limit: AUTH_BUFFER_LIMIT }, 'ws auth-buffer overflow');
          pending.length = 0;
          closeOnce(CLOSE_BUFFER_OVERFLOW, 'auth buffer overflow');
          return;
        }
        pending.push(event);
        return;
      }

      // state === 'authed'
      // Unreachable: `authed` and `state = 'authed'` are always assigned
      // together in the hello-resolution handler above (never one without
      // the other) — this is a defensive invariant check, not a live branch.
      /* v8 ignore next 5 */
      if (!authed) {
        log.warn({}, 'authed state without conn');
        closeOnce(CLOSE_AUTH_FAILED, 'invariant');
        return;
      }
      this.handleSurfaceEvent(authed, event, log);
    });

    socket.on('close', (code: number, reasonBuf: Buffer) => {
      const closeInfo = {
        code,
        reason: reasonBuf.toString(),
        closedBy: closeSide(socket, code),
      };
      clearTimeout(helloTimer);
      state = 'closed';
      if (authed) {
        const conn = authed;
        const lastForSurface = this.removeConn(conn);
        log.info({ surfaceId: conn.surfaceId, lastForSurface, ...closeInfo }, 'ws close');
        // Presence goes offline only when the surface's LAST socket goes: a
        // second window closing must not mark the whole surface offline (nor,
        // as it once did, unroute the window that is still open).
        if (lastForSurface) {
          this.deps.presence.offline(conn.accountId, conn.surfaceId);
        }
      } else {
        log.info({ ...closeInfo }, 'ws close (pre-auth)');
      }
    });

    socket.on('error', (err: Error) => {
      log.warn({ err: err.message }, 'ws error');
    });
  }

  private async handleHello(
    socket: WebSocket,
    hello: Extract<WireEvent, { type: 'hello' }>,
    log: Logger,
  ): Promise<ConnectedSurface | typeof HOST_CONN | null> {
    const account = this.deps.registry.getAccount();
    if (!account) {
      log.warn({}, 'hello rejected: no account bootstrapped');
      socket.send(encode({ type: 'auth.revoked', reason: 'no account' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'no account');
      return null;
    }
    if (!hello.auth) {
      log.warn({}, 'hello rejected: missing auth token');
      socket.send(encode({ type: 'auth.revoked', reason: 'missing auth' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'missing auth');
      return null;
    }

    const nowSec = this.deps.nowSec ? this.deps.nowSec() : Math.floor(Date.now() / 1000);

    if (hello.clientType === 'host') {
      return this.handleHostHello(socket, hello, account, nowSec, log);
    }

    let claims;
    try {
      claims = await verifySurfaceCredential(hello.auth, {
        userPublicKey: account.userPublicKey,
        now: nowSec,
      });
    } catch (err) {
      // An EXPIRED-but-otherwise-valid credential is transient: the surface
      // should refresh / re-mint, NOT wipe its pairing. Emitting auth.revoked
      // here (the destructive "wipe credential + re-pair" signal) would force a
      // needless re-pair loop on every token expiry. Send the dedicated
      // auth.expired frame instead; reserve auth.revoked for genuine
      // revocations and tampered/forged credentials.
      if (err instanceof CredentialExpiredError) {
        log.warn(
          { err: err.message, clientType: hello.clientType, clientVersion: hello.clientVersion },
          'hello rejected: credential expired',
        );
        socket.send(encode({ type: 'auth.expired', reason: 'credential expired' }));
        serverClose(socket, CLOSE_AUTH_FAILED, 'credential expired');
        return null;
      }
      // Name the client. Diagnosing a retry storm in the live log otherwise
      // means guessing WHICH surface holds the dead credential — phone, desktop,
      // a browser tab left open — and the crypto error alone cannot tell them
      // apart. The hello says who it is; record it.
      log.warn(
        {
          err: (err as Error).message,
          clientType: hello.clientType,
          clientVersion: hello.clientVersion,
        },
        'hello rejected: bad credential',
      );
      socket.send(encode({ type: 'auth.revoked', reason: 'invalid credential' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'invalid credential');
      return null;
    }

    if (this.deps.registry.isRevoked(claims.surface_id)) {
      log.warn({ surfaceId: claims.surface_id }, 'hello rejected: revoked');
      socket.send(encode({ type: 'auth.revoked', reason: 'surface revoked' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'revoked');
      return null;
    }

    // Every surface states who it is each time it connects, so a device paired
    // before devices had an identity gets one here, by the same path as a new one.
    if (!isDeviceSurfaceKind(claims.surface_kind)) {
      if (hello.deviceId === undefined || hello.deviceName === undefined) {
        this.logTooOld(claims.surface_id, log, {
          surfaceId: claims.surface_id,
          clientType: hello.clientType,
          clientVersion: hello.clientVersion,
          why: 'no device identity',
        });
        serverClose(socket, CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
        return null;
      }
      for (const merged of this.deps.registry.recordDevice(
        claims.surface_id,
        hello.deviceId,
        hello.deviceName,
      )) {
        log.info({ surfaceId: claims.surface_id, merged }, 'device listed twice: merged');
        this.terminateSurface(merged, 'surface merged into the same device');
      }
    }

    // A surface below the minimum protocol is told to update (spec/03 §
    // Compatibility contract). One that states no protocol predates the field
    // and speaks 3.
    if ((hello.protocol ?? 3) < MIN_SURFACE_PROTOCOL) {
      this.logTooOld(claims.surface_id, log, {
        surfaceId: claims.surface_id,
        clientType: hello.clientType,
        clientVersion: hello.clientVersion,
        why: `protocol ${hello.protocol ?? 3} is below ${MIN_SURFACE_PROTOCOL}`,
      });
      serverClose(socket, CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
      return null;
    }

    const conn: ConnectedSurface = {
      socket,
      accountId: account.accountId,
      surfaceId: claims.surface_id,
      surfaceKind: claims.surface_kind as ConnectedSurface['surfaceKind'],
      watchedChats: new Set(),
    };
    this.addConn(conn);
    this.noteSeen(claims.surface_id);
    // Record the client's self-reported build alongside presence, so
    // `GET /api/version` can report what each DEVICE is running (spec/11 §
    // Version reporting) — not just what the box has published. This is the only
    // moment a client states its build, so it must be captured here.
    this.deps.presence.online(
      account.accountId,
      claims.surface_id,
      claims.surface_kind as ConnectedSurface['surfaceKind'],
      Date.now(),
      {
        version: hello.clientVersion,
        ...(hello.clientGitSha ? { gitSha: hello.clientGitSha } : {}),
        ...(hello.clientBuiltAt ? { builtAt: hello.clientBuiltAt } : {}),
      },
    );

    log.info(
      {
        accountId: account.accountId,
        surfaceId: claims.surface_id,
        surfaceKind: claims.surface_kind,
      },
      'ws authed',
    );

    // auth.ok welcome — surfaces don't have to infer success. Carries the
    // served web-bundle hash so the surface live-reloads after a deploy
    // (spec/14 § Live updates): every deploy restarts the server, so this
    // reconnect delivers the new version.
    const webBundleHash = this.deps.getAppVersion?.();
    socket.send(
      encode({
        type: 'auth.ok',
        accountId: account.accountId,
        surfaceId: claims.surface_id,
        hosts: this.hostRoster(),
        ...(webBundleHash ? { webBundleHash } : {}),
        ...(this.deps.chatLogStore ? { accountFeed: true as const } : {}),
        // So a surface that meets a frame it cannot read can tell which side
        // is behind: itself (update) or the other end (wait, and say so).
        protocol: WIRE_PROTOCOL_VERSION,
        ...(this.deps.serverVersion ? { serverVersion: this.deps.serverVersion } : {}),
      }),
    );

    // Composer drafts (spec/14 § Composer): account-wide, not per-host, so
    // unlike the per-host loop below this is sent once, right after auth.ok —
    // a newly-connecting surface needs the full snapshot even if every host is
    // asleep.
    const drafts = this.deps.composerDrafts?.list() ?? [];
    if (drafts.length > 0) {
      socket.send(encode({ type: 'composer_draft.list', drafts }));
    }

    // Always sent (even empty), like the new-chat snapshot below, so a
    // surface drops a chip removed elsewhere while it was away.
    if (this.deps.composerAttachments) {
      socket.send(
        encode({
          type: 'composer_draft.attachments_list',
          drafts: this.deps.composerAttachments.list().map((e) => ({
            chatId: e.key,
            attachments: e.attachments,
            updatedAt: e.updatedAt,
          })),
        }),
      );
    }

    const viewPosition = this.deps.viewPosition?.get();
    if (viewPosition) socket.send(encode({ type: 'view_position.updated', ...viewPosition }));

    // New-chat drafts: always sent (even empty) so a surface drops any draft
    // that was deleted elsewhere while it was away.
    if (this.deps.newChatDrafts) {
      socket.send(encode({ type: 'new_chat_draft.list', drafts: this.deps.newChatDrafts.list() }));
    }
    // Tasks: always sent, so a surface that was away draws the current list.
    if (this.deps.tasks) socket.send(encode(this.deps.tasks.state()));
    if (this.deps.newChatAttachments) {
      socket.send(
        encode({
          type: 'new_chat_draft.attachments_list',
          drafts: this.deps.newChatAttachments.list().map((e) => ({
            id: e.key,
            attachments: e.attachments,
            updatedAt: e.updatedAt,
          })),
        }),
      );
    }

    // Greet with each registered host's presence. Every registered host is
    // named — including ones that have never connected — so a surface can
    // render the whole Hosts list without waiting for a `host.online` that
    // an asleep host will never send.
    for (const hostId of this.registeredHostIds()) {
      socket.send(
        encode(
          this.deps.hostLink.isOnline(hostId)
            ? { type: 'host.online', hostId }
            : this.hostOfflineEvent(hostId),
        ),
      );
      // Each host's folder registry, from the greeting alone (spec/03 §
      // Host events — `folders.list` is "sent on connect"). A host only emits
      // it when its own link authenticates, so a surface that connects later
      // would otherwise have an empty picker until something changed on that
      // host. The server replays its cached snapshot per host.
      const folders = this.lastFolderList.get(hostId);
      if (folders) socket.send(encode(folders));
      // Each host's Claude Code settings + memory entries, same reasoning
      // (spec/03 § Host events — `claude_settings.list` is "sent on connect").
      const claudeSettings = this.lastClaudeSettings.get(hostId);
      if (claudeSettings) socket.send(encode(claudeSettings));
    }
    // Every live call on the account (spec/07 § A call can move between
    // devices): the surface replaces its list with this, so a call that ended
    // while it was away is gone the moment it reconnects.
    socket.send(encode(this.voiceCallsSnapshot()));
    // The shared settings, from the greeting alone (spec/03 § Settings).
    const shared = this.deps.sharedSettings?.();
    if (shared) socket.send(encode(shared));
    const timersNow = this.deps.timersSnapshot?.();
    if (timersNow) socket.send(encode(timersNow));
    const cardsNow = this.deps.cardsSnapshot?.();
    if (cardsNow) socket.send(encode(cardsNow));

    return conn;
  }

  /**
   * Host hello gate (spec/10 ## Host registration). The host presents an
   * EdDSA-JWT daemonKey; we verify it against the account user key, confirm the
   * presented daemon_id matches the one registered in the registry, and check
   * revocation. On success the socket is handed to the InboundHostLink via
   * `attachHost`, and `host.online` fans out to surfaces.
   *
   * Close-code discipline mirrors the surface gate: only a *genuine* revocation
   * emits `auth.revoked` (a destructive signal that tells a client to wipe its
   * credential + re-pair). A bad/unknown/foreign daemonKey just closes 4401.
   */
  private async handleHostHello(
    socket: WebSocket,
    hello: Extract<WireEvent, { type: 'hello' }>,
    account: NonNullable<ReturnType<Registry['getAccount']>>,
    nowSec: number,
    log: Logger,
  ): Promise<typeof HOST_CONN | null> {
    if (!this.deps.attachHost) {
      log.error({}, 'host hello rejected: no attachHost wired');
      serverClose(socket, CLOSE_AUTH_FAILED, 'host link unavailable');
      return null;
    }
    // Non-null: the surface-gate caller rejects a hello with no `auth` before
    // dispatching here, so a host hello always carries one.
    const auth = hello.auth as string;

    let claims;
    try {
      claims = await verifyDaemonKey(auth, {
        userPublicKey: account.userPublicKey,
        now: nowSec,
      });
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'host hello rejected: bad daemonKey');
      serverClose(socket, CLOSE_AUTH_FAILED, 'invalid daemonKey');
      return null;
    }

    // A host must be registered, and the presented daemon_id must match.
    const registered = this.deps.registry.getDaemonKey(claims.daemon_id);
    if (!registered) {
      log.warn({ hostId: claims.daemon_id }, 'host hello rejected: unknown host');
      serverClose(socket, CLOSE_AUTH_FAILED, 'unknown host');
      return null;
    }

    if (this.deps.registry.isDaemonKeySuperseded(claims.daemon_id, claims.iat)) {
      log.warn({ hostId: claims.daemon_id }, 'host hello rejected: key from an earlier pairing');
      socket.send(encode({ type: 'auth.revoked', reason: 'host key superseded' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'host key superseded');
      return null;
    }

    if (this.deps.registry.isRevoked(claims.daemon_id)) {
      // Genuine revocation — emit auth.revoked so the host wipes its key.
      log.warn({ hostId: claims.daemon_id }, 'host hello rejected: revoked');
      socket.send(encode({ type: 'auth.revoked', reason: 'host revoked' }));
      serverClose(socket, CLOSE_AUTH_FAILED, 'host revoked');
      return null;
    }

    // A host below the minimum protocol is told to update and dropped: there is
    // no second way of talking to it (spec/03 § Host protocol).
    if ((hello.protocol ?? 0) < MIN_HOST_PROTOCOL || hello.outboxEpoch === undefined) {
      log.error(
        { clientVersion: hello.clientVersion, protocol: hello.protocol ?? null },
        'host hello rejected: its protocol is older than this server supports; update the host',
      );
      serverClose(socket, CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON);
      return null;
    }
    log.info({ hostId: claims.daemon_id, label: claims.label }, 'host authed');

    // The host isn't a surface, so it has no presence record — stash its
    // self-reported build here for `GET /api/version` (spec/11 § Version
    // reporting). Survives the link dropping, so the panel can still say WHICH
    // host build went offline.
    this.hostBuild = {
      version: hello.clientVersion,
      ...(hello.clientGitSha ? { gitSha: hello.clientGitSha } : {}),
      ...(hello.clientBuiltAt ? { builtAt: hello.clientBuiltAt } : {}),
    };

    // auth.ok welcome.
    socket.send(
      encode({
        type: 'auth.ok',
        accountId: account.accountId,
        surfaceId: claims.daemon_id,
        hosts: this.hostRoster(),
        protocol: WIRE_PROTOCOL_VERSION,
        ...(this.deps.serverVersion ? { serverVersion: this.deps.serverVersion } : {}),
      }),
    );

    // Hand the live socket to the link. This flips status → online and fans
    // out daemon.online to surfaces (via the link's onStatus subscription set
    // up in the constructor). attach() also closes any prior host socket.
    const replaced = this.connectedHosts.get(claims.daemon_id)?.socket;
    if (replaced && replaced !== socket && replaced.readyState === replaced.OPEN) {
      this.replacingHosts.add(claims.daemon_id);
    }
    try {
      this.deps.attachHost(socket, claims.daemon_id, { outboxEpoch: hello.outboxEpoch });
    } finally {
      this.replacingHosts.delete(claims.daemon_id);
    }
    this.connectedHosts.set(claims.daemon_id, { socket, version: hello.clientVersion, log });
    this.bringHostInStep(socket, claims.daemon_id, hello.clientVersion, log);

    return HOST_CONN;
  }

  /**
   * Re-check every connected host when the published host build changes.
   *
   * A deploy restarts this server BEFORE it publishes the host (the host
   * lane runs last), so the hosts reconnect while the manifest still names
   * the old build and there is nothing yet to send them to. Without this they
   * would stay behind until they next happened to reconnect. Called on a timer
   * by the app; does nothing unless the published build actually moved.
   *
   * "Moved" includes a target being added at the same version: the Linux and
   * Mac artifacts are published a minute apart, and a Mac told to update in
   * that minute refuses (no darwin artifact yet) — so the Mac build landing
   * has to count as a change, or the Mac is never told again.
   */
  recheckHostVersions(): void {
    const published = this.deps.publishedHost?.() ?? null;
    const key = published
      ? `${published.version} ${[...published.targets].sort().join(',')}`
      : null;
    if (key === this.lastPublishedHost) return;
    this.lastPublishedHost = key;
    for (const [hostId, d] of this.connectedHosts) {
      if (d.socket.readyState !== d.socket.OPEN) {
        this.connectedHosts.delete(hostId);
        continue;
      }
      this.bringHostInStep(d.socket, hostId, d.version, d.log);
    }
  }

  /**
   * A host on a different version from this server is a fault, not a state
   * (host-lockstep.ts). Behind with the matching build published: tell it to
   * update — its own gate holds the restart until its running turns finish.
   * Anything else it cannot fix is logged as an error naming which side is
   * stale, never left to surface later as a chat that cannot be reached.
   */
  private bringHostInStep(
    socket: WebSocket,
    hostId: string,
    hostVersion: string,
    log: Logger,
  ): void {
    const serverVersion = this.deps.serverVersion;
    if (!serverVersion || !this.deps.publishedHost) return;
    const publishedVersion = this.deps.publishedHost()?.version ?? null;
    // A release is mirrored and this server has not restarted into it yet: have
    // the host download it now, so it can swap the moment the server does.
    const stage = hostStageTarget({ serverVersion, hostVersion, publishedVersion });
    if (stage && (!this.deps.autoUpdateHosts || this.deps.autoUpdateHosts())) {
      log.info({ hostId, hostVersion, serverVersion, stage }, 'telling host to stage the release');
      socket.send(encode({ type: 'host.stage', hostId, version: stage }));
    }
    const step = hostLockstep({ serverVersion, hostVersion, publishedVersion });
    const ctx = { hostId, hostVersion, serverVersion, publishedVersion };
    switch (step.kind) {
      case 'in-step':
      case 'incomparable':
        return;
      case 'update':
        if (this.deps.autoUpdateHosts && !this.deps.autoUpdateHosts()) return;
        // Components update independently: a host inside the supported window
        // still speaks to this server, so it catches up on its own scheduled
        // check, when idle. Forcing it here restarts it mid-chat.
        if (hostSupport(hostVersion).supported) {
          log.info(ctx, 'host is behind the server but supported; it will update when idle');
          return;
        }
        log.warn(ctx, 'host is behind the server; telling it to update');
        socket.send(encode({ type: 'host.update', hostId }));
        return;
      case 'unpublished':
        log.error(
          ctx,
          'host is behind the server and the matching host build is not published — deploy the host',
        );
        return;
      case 'server-behind':
        log.error(ctx, 'host is AHEAD of the server — the server is stale; deploy the server');
        return;
    }
  }

  /**
   * Refuse a surface frame with a named reason. Control errors carry
   * `OUT_OF_BAND_SEQ`: they are not part of any chat's replayable stream.
   */
  private sendControlError(
    conn: ConnectedSurface,
    code: 'invalid_frame' | 'host_not_registered',
    message: string,
    chatId = 'pending-spawn',
  ): void {
    conn.socket.send(
      encode({
        type: 'chat.error',
        chatId,
        error: { code, message },
        seq: OUT_OF_BAND_SEQ,
      }),
    );
  }

  /**
   * Re-publish a host's self-description to every surface after the SERVER
   * changed something it owns (its name, whether it runs the Manager). Without this the
   * change would only appear the next time the host happened to speak.
   */
  private republishHost(hostId: string): void {
    const cached = this.lastHostReport.get(hostId);
    if (!cached) return;
    const updated = this.withServerOwnedHostFields(cached);
    this.lastHostReport.set(hostId, cached);
    const wire = encode(updated);
    for (const conn of this.allConns()) conn.socket.send(wire);
  }

  // ---- surface → host ----

  /**
   * Send what a person said to the host that owns the chat, through its inbox
   * (spec/01 § Host inbox). It is on the server's disk before this returns; when
   * that fails nothing was accepted and the sender is told so, instead of the
   * failure escaping the socket's message handler.
   */
  private relayToHost(
    conn: ConnectedSurface,
    event: Extract<
      WireEvent,
      {
        type: 'chat.input' | 'chat.permission_response' | 'chat.fork_request' | 'chat.side_request';
      }
    >,
    slog: Logger,
  ): void {
    try {
      this.deps.hostLink.send(conn.surfaceId, event);
    } catch (err) {
      const chatId = event.chatId;
      slog.error(
        { chatId, type: event.type, err: (err as Error).message },
        'could not save a message for the host; refusing it',
      );
      if (chatId === undefined) return;
      this.sendToConns(conn.surfaceId, {
        type: 'chat.error',
        chatId,
        error: {
          code: 'input_not_saved',
          message: 'The server could not save your message, so it was not sent. Try again.',
        },
        seq: OUT_OF_BAND_SEQ,
        ...('localId' in event ? { rejectedLocalId: event.localId } : {}),
      });
    }
  }

  /**
   * A message held for this chat's host expired while no surface was connected to
   * be told (spec/12 § Host-offline UX). A surface that opens the chat is told
   * now: the chat's state, and the error in words, so it is never shown only to
   * whoever happened to be listening at the time.
   */
  private tellHeldExpired(conn: ConnectedSurface, chatId: string): void {
    const status = this.deps.chatRegistry.get(chatId)?.chatStatus;
    if (status?.state !== 'failed' || status.reason !== 'held_message_expired') return;
    const state = this.deps.chatRegistry.stateEventFor(chatId);
    if (state) this.sendToConns(conn.surfaceId, state);
    this.sendToConns(conn.surfaceId, {
      type: 'chat.error',
      chatId,
      error: { code: 'held_message_expired', message: status.message ?? 'A held message expired.' },
      seq: OUT_OF_BAND_SEQ,
    });
  }

  /**
   * One frame the server fails to handle is that frame's failure, logged with
   * its type. Thrown from the socket's message handler it exited the server,
   * and the surface resending the same frame on reconnect did it again.
   */
  private handleSurfaceEvent(conn: ConnectedSurface, event: WireEvent, log: Logger): void {
    try {
      this.dispatchSurfaceEvent(conn, event, log);
    } catch (err) {
      log.error(
        { err, type: event.type, surfaceId: conn.surfaceId },
        'ws: handling a surface frame failed',
      );
    }
  }

  private dispatchSurfaceEvent(conn: ConnectedSurface, event: WireEvent, log: Logger): void {
    const slog = log.child({
      accountId: conn.accountId,
      surfaceId: conn.surfaceId,
      ...('chatId' in event && typeof event.chatId === 'string' ? { chatId: event.chatId } : {}),
    });

    // ---- host addressing gate (spec/03 § Host events, spec/04 § Spawn) ----
    // Every surface→server frame that carries a `hostId` names ONE host.
    // If that host is not registered against this account the frame is
    // refused HERE, before any id is allocated or anything is relayed, and the
    // surface is told which value was wrong. Relaying it would hand the work to
    // whichever host happens to be attached — indistinguishable from correct
    // routing while one host is online, and the wrong filesystem the moment
    // there are two. NO FALLBACK.
    // Gated by TYPE, not merely by "has a hostId": a frame of a type that is
    // not valid surface→server at all must still be rejected as a bad type
    // (4400) rather than answered with a host error, so the two checks must not
    // compete for the same frame.
    const addressed = isHostAddressedSurfaceEvent(event.type)
      ? (event as { hostId?: unknown }).hostId
      : undefined;
    if (typeof addressed === 'string' && !this.deps.registry.isRegisteredHost(addressed)) {
      slog.warn(
        { type: event.type, hostId: addressed, known: this.deps.registry.registeredHostIds() },
        'host-addressed frame rejected: unregistered hostId',
      );
      const chatId =
        'chatId' in event && typeof event.chatId === 'string' ? event.chatId : 'pending-spawn';
      conn.socket.send(
        encode({
          type: 'chat.error',
          chatId,
          error: {
            code: 'host_not_registered',
            message: `no host registered with hostId: ${addressed}`,
          },
          // Control error with no chat behind it — never a replayable stream event.
          seq: OUT_OF_BAND_SEQ,
        }),
      );
      return;
    }

    // The server's queue holds every waiting message (spec/04 § Message queueing) and
    // answers the controls for them itself. One it no longer holds has already been
    // handed to the host, which has no queue to ask.
    const queue = this.deps.serverQueue;
    if (queue) {
      if (event.type === 'chat.unqueue_request') {
        if (!queue.unqueue(event.chatId, event.localId)) {
          queue.refuse('unqueue', event.chatId, event.localId, conn.surfaceId);
        }
        return;
      }
      if (event.type === 'chat.edit_queued_request') {
        if (!queue.edit(event.chatId, event.localId, event.message)) {
          queue.refuse('edit', event.chatId, event.localId, conn.surfaceId);
        }
        return;
      }
      if (event.type === 'chat.promote_request') {
        if (!queue.promote(event.chatId, event.localId, conn.surfaceId)) {
          queue.refuse('promote', event.chatId, event.localId, conn.surfaceId);
        }
        return;
      }
      // A person's Stop ends the turn they were watching; what an agent or the host
      // had queued behind it would start the moment it settles, and Stop would
      // look like it did nothing.
      if (event.type === 'chat.stop_request') queue.dropMachine(event.chatId);
    }
    switch (event.type) {
      case 'surface.heartbeat': {
        this.deps.presence.heartbeat(conn.accountId, conn.surfaceId);
        this.noteSeen(conn.surfaceId);
        // Pong so the surface has an application-level liveness signal and can
        // detect a half-open ("zombie") socket on flaky mobile / train data —
        // where TCP dies silently and the browser never fires `close`. Best
        // effort: a throwing socket must not take the hub down (terminateSurface
        // handles dead sockets elsewhere).
        try {
          conn.socket.send(encode({ type: 'surface.heartbeat_ack' }));
        } catch (err) {
          slog.warn({ err }, 'failed to send surface.heartbeat_ack');
        }
        return;
      }
      case 'surface.input': {
        if (event.machineHostId !== undefined) {
          this.deps.onHostSleep?.(event.machineHostId, event.away === 'asleep');
        }
        this.deps.presence.input(conn.accountId, conn.surfaceId, event.idleMs, Date.now(), {
          scope: event.scope,
          ...(event.away ? { away: event.away } : {}),
        });
        return;
      }
      case 'surface.speech_engines': {
        this.deps.speechEngines?.set(conn.surfaceId, { stt: event.stt, tts: event.tts });
        return;
      }
      case 'surface.foregrounded':
      case 'surface.backgrounded': {
        // Not persisted for PRESENCE (we reuse heartbeat semantics so a surface
        // that explicitly foregrounds doesn't fall stale) — but it IS the
        // visibility half of `patch_activity`'s dwell-time reconstruction
        // (activity-log.ts), which presence's current-state-only model can't answer.
        this.deps.presence.heartbeat(conn.accountId, conn.surfaceId);
        this.deps.activity?.recordVisibility(conn.surfaceId, event.type === 'surface.foregrounded');
        return;
      }
      case 'voice.end_call_request': {
        this.endCall(conn, event);
        return;
      }
      case 'chat.focus_change': {
        this.deps.presence.setFocus(conn.accountId, conn.surfaceId, event.chatId);
        this.deps.activity?.recordFocus(conn.surfaceId, event.chatId);
        if (event.chatId === null) {
          // Unsubscribe from everything the device is not following on the
          // account feed: a chat closed or an app backgrounded must not stop
          // the followed chats' entries reaching the device's copy.
          conn.watchedChats.clear();
          for (const chatId of conn.followedChats ?? []) conn.watchedChats.add(chatId);
        } else {
          conn.watchedChats.add(event.chatId);
          this.tellHeldExpired(conn, event.chatId);
        }
        // Forward upstream so the host can route notifications correctly.
        // Stamp the originating surfaceId (the same addressed-reply pattern) so the
        // host can re-target that surface's open voice session — the bare
        // event has no surfaceId and the host link drops the routing arg.
        // spec/07 ## Focus-follow.
        const taggedFocus: WireEvent = { ...event, forSurfaceId: conn.surfaceId };
        this.deps.hostLink.send(conn.surfaceId, taggedFocus);
        return;
      }
      case 'chat.input': {
        // Delivery is the host inbox's job (spec/01 § Host inbox): the message
        // is on the server's disk before this surface is told it was accepted,
        // and the host applies it once, by `(chatId, localId)` in its own log. A
        // redelivery from a surface's pending-timeout therefore goes through
        // too, and the host re-acknowledges it.
        // chat.input is a focus signal too — surface clearly cares about this chat.
        conn.watchedChats.add(event.chatId);
        // A message sent is a draft done (spec/14 § Composer): drop the chat's
        // server draft whichever surface sent it, so a surface that did not
        // clear its own copy (killed mid-send, a different surface) cannot
        // resurrect already-sent text on the next snapshot. Only while the draft
        // still is that message: a redelivery must not wipe what the user has
        // typed since.
        const draft = this.deps.composerDrafts?.get(event.chatId);
        if (draft !== undefined && draft.text.trim() === event.message.trim()) {
          this.deps.composerDrafts?.clear(event.chatId);
        }
        // Group 12 (HIGH-1): strip `source` on the surface ingress path.
        // Only the voice-device hook may attach `source`
        // (per ChatInputSource JSDoc). A surface that sets it would otherwise
        // spoof the reply-router into routing the next assistant message to
        // an attacker-chosen voice device.
        // The same goes for what only the host sets when it sends a turn back.
        const {
          source: _spoofGuard,
          trigger: _trigger,
          fork: _fork,
          voicePrefix: _prefix,
          reveal: _reveal,
          drawnAtSeq: _drawn,
          ...sanitized
        } = event;
        void [_spoofGuard, _trigger, _fork, _prefix, _reveal, _drawn];
        const sanitizedEvent = sanitized as typeof event;
        if (this.deps.serverQueue?.enqueue(conn.surfaceId, sanitizedEvent)) return;
        this.relayToHost(conn, sanitizedEvent, slog);
        return;
      }
      case 'chat.spawn_request': {
        // Allocate the ChatId server-side per spec/04 (ULID). The host
        // honours the supplied id rather than generating its own.
        const chatId = event.chatId ?? this.deps.idGenerator();
        // spec/04 § Tasks: file the chat under its task here, and strip the
        // field — the host's schema does not know it.
        const { taskId, ...forHost } = event;
        if (taskId !== undefined) {
          if (!this.deps.tasks) {
            this.sendControlError(conn, 'invalid_frame', 'tasks are not available on this server');
            return;
          }
          try {
            this.deps.tasks.apply({ kind: 'chat.assign', chatId, taskId });
          } catch (err) {
            if (!(err instanceof TaskOpError)) throw err;
            this.sendControlError(conn, 'invalid_frame', err.message);
            return;
          }
        }
        const tagged: WireEvent = { ...forHost, chatId };
        conn.watchedChats.add(chatId);
        this.deps.hostLink.send(conn.surfaceId, tagged);
        return;
      }
      case 'chat.call_response': {
        // Group 11: surface-side accept/decline. Server-routed to the
        // call orchestrator via the dedicated callbacks rather than the
        // host link.
        if (this.deps.onCallResponse) {
          this.deps.onCallResponse(conn.surfaceId, event);
        }
        return;
      }
      // ---- composer drafts the SERVER owns (spec/14 § Composer) ----
      // Not relayed to the host at all — a chat's host can be asleep while
      // its draft still has to reach every other open surface. The store's own
      // `onChange` (wired in the constructor) does the broadcast, so these
      // cases are just the write.
      case 'composer_draft.set': {
        this.deps.composerDrafts?.set(event.chatId, event.text);
        return;
      }
      case 'composer_draft.clear': {
        this.deps.composerDrafts?.clear(event.chatId);
        return;
      }
      case 'view_position.set': {
        const { type: _t, ...pos } = event;
        const changed = this.deps.viewPosition?.set(conn.surfaceId, pos, conn.surfaceKind);
        slog.info(
          { surfaceId: conn.surfaceId, page: pos.page, id: pos.id, seq: pos.seq, changed },
          changed ? 'view-position: set' : 'view-position: ignored, unchanged',
        );
        return;
      }
      // ---- tasks the SERVER owns (spec/04 § Tasks) ----
      case 'tasks.op': {
        if (!this.deps.tasks) {
          this.sendControlError(conn, 'invalid_frame', 'tasks are not available on this server');
          return;
        }
        let archive: string[];
        try {
          ({ archive } = this.deps.tasks.apply(event.op));
        } catch (err) {
          if (!(err instanceof TaskOpError)) throw err;
          this.sendControlError(conn, 'invalid_frame', err.message);
          return;
        }
        // Ticking a task off archives its chats exactly as the user archiving
        // each by hand: the same frame, routed to each chat's own host.
        for (const chatId of archive) {
          this.deps.hostLink.send(conn.surfaceId, {
            type: 'chat.archive_request',
            chatId,
            archived: true,
          });
        }
        return;
      }
      case 'new_chat_draft.set': {
        this.deps.newChatDrafts?.set(event.draft);
        return;
      }
      case 'new_chat_draft.remove': {
        this.deps.newChatDrafts?.remove(event.id);
        return;
      }
      // ---- host-scoped controls the SERVER owns (spec/03 § Host events) ----
      // The registry entry — not the host — holds the user-editable name and
      // which host runs the Manager, so these two are answered here and the result is
      // pushed to every surface. The host is told as well, so its own CLI
      // and self-description agree with the registry.
      case 'host.rename': {
        try {
          this.deps.registry.setHostName(event.hostId, event.hostName);
        } catch (err) {
          this.sendControlError(conn, 'invalid_frame', (err as Error).message);
          return;
        }
        slog.info(
          { hostId: event.hostId, hostName: event.hostName },
          'host renamed (server registry)',
        );
        this.deps.hostLink.sendTo(event.hostId, conn.surfaceId, event);
        this.republishHost(event.hostId);
        return;
      }
      // ---- host-scoped controls the HOST owns ----
      // Relayed to the host the frame names (never to whichever host
      // happens to be attached — the gate above already refused an id this
      // account has not registered).
      case 'host.settings':
      case 'host.component_install':
      case 'host.backend_install':
      case 'host.component_remove':
      case 'host.update':
      case 'host.folder_add':
      case 'host.folder_remove':
      // These three reach the host the same way as their siblings above, and
      // were missing from this list — so the surface sent them, the host knew
      // how to handle them, and the SERVER dropped them in between. Because the
      // gap lands in `default:`, the frame was not merely ignored: it was warned
      // about as "disallowed" and the surface's socket was closed under it. Its
      // pending state ("Adding…") then had nothing to resolve it, so the account
      // simply never appeared and nothing said why.
      //
      // Anything relayed to a host needs a case here as well as a wire type,
      // a UI sender and a host handler; three of those four are no use.
      case 'host.backend_add_account':
      case 'host.backend_usage_refresh':
      case 'host.voice_catalog_refresh':
      case 'host.claude_settings_set':
      case 'host.claude_memory_delete':
      case 'host.claude_memory_set': {
        this.deps.hostLink.sendTo(event.hostId, conn.surfaceId, event);
        return;
      }
      case 'chat.fork_request':
      case 'chat.side_request': {
        // The fork point comes from the server's record of the chat, never the
        // host's own log (spec/04 § Forking): an edit forks the active track, a
        // side thread the track its message is on. A value the surface sent is
        // replaced.
        const { forkPoint: _sent, ...request } = event;
        void _sent;
        const row = this.deps.chatRegistry.get(event.chatId);
        const branchId =
          event.type === 'chat.side_request'
            ? (event.branchId ?? row?.activeBranchId ?? undefined)
            : (row?.activeBranchId ?? undefined);
        const point =
          this.deps.chatLogStore?.forkPoint(
            event.chatId,
            branchId !== undefined ? { branches: row?.branches ?? [], branchId } : undefined,
            event.seq,
            event.type === 'chat.fork_request' ? 'edit' : 'side',
            row?.model,
          ) ?? null;
        if (point === null) {
          slog.warn(
            { chatId: event.chatId, seq: event.seq, type: event.type },
            'fork refused: no fork point for this seq in the record',
          );
          this.sendToConns(conn.surfaceId, {
            type: 'chat.error',
            chatId: event.chatId,
            error: {
              code: 'fork_point_not_found',
              message:
                event.type === 'chat.fork_request'
                  ? `no user turn at seq ${event.seq} to fork from`
                  : `no message at seq ${event.seq} to hang a side thread off`,
            },
            seq: OUT_OF_BAND_SEQ,
          });
          return;
        }
        this.relayToHost(conn, { ...request, forkPoint: point } as never, slog);
        return;
      }
      case 'chat.permission_response': {
        this.relayToHost(conn, event, slog);
        return;
      }
      case 'chat.continue_request': {
        // spec/12 § Continue: one entry for every surface, and the server alone
        // decides whether it goes on to the host.
        this.forwardContinue(event.chatId, conn.surfaceId);
        return;
      }
      case 'chat.stop_request':
      case 'chat.tool_cancel_request':
      case 'chat.resume_now_request':
      case 'chat.branch_switch_request':
      case 'chat.branch_rename_request':
      case 'chat.send_back_request':
      case 'chat.resume_request':
      case 'chat.pin_request':
      case 'chat.question_activity':
      case 'meeting.control_request':
      case 'meeting.get_request':
      case 'meeting.audio':
      case 'patch.browser_view.watch':
      case 'patch.browser_view.stop':
      case 'patch.browser_handoff.input':
      case 'patch.browser_handoff.control':
      case 'patch.browser_view.input':
      case 'patch.browser_view.drive':
      case 'patch.browser_view.open':
      case 'meeting.action_request':
      case 'meeting.notes_request':
      case 'meeting.my_notes_request':
      case 'meeting.writeup_request':
      case 'meeting.research_request':
      case 'chat.archive_request':
      case 'chat.snooze_request':
      case 'chat.snooze_back_clear_request':
      case 'chat.ask_done_request':
      case 'chat.hide_request':
      case 'file.write':
      case 'chat.settings':
      // spec/04 § Model — the chat's host owns its model, so the surface's
      // switch is relayed untouched and answered by the `chat.state` that host
      // emits. The server holds no model of its own to keep in step.
      case 'chat.model_request':
      case 'chat.running_stop':
      case 'chat.handoff_recover_request':
      case 'chat.account_request':
      case 'patch.peek.request':
      case 'patch.send_to':
      case 'patch.spawn':
      case 'ack': {
        if ('chatId' in event && typeof event.chatId === 'string') {
          conn.watchedChats.add(event.chatId);
        }
        const went = this.deps.hostLink.send(conn.surfaceId, event);
        // A stop or a queue operation that did not reach its host is said to the
        // person who pressed it: it did nothing, and nothing will do it later.
        if (
          !went &&
          'chatId' in event &&
          typeof event.chatId === 'string' &&
          LIVE_CHAT_REQUESTS.has(event.type)
        ) {
          this.sendToConns(conn.surfaceId, {
            type: 'chat.error',
            chatId: event.chatId,
            error: {
              code: 'daemon_unavailable',
              message:
                "This chat's host is offline, so that did not reach it. Try again when it is back.",
            },
            seq: OUT_OF_BAND_SEQ,
          });
        } else if (
          went &&
          'chatId' in event &&
          typeof event.chatId === 'string' &&
          LIVE_CHAT_REQUESTS.has(event.type)
        ) {
          // Handed to a socket that may be dead: nothing answers a stop, so it is
          // remembered until the host speaks again, or is found to be away.
          const host =
            this.deps.chatRegistry.get(event.chatId)?.hostId ?? this.deps.hostLink.hostId();
          if (host !== null) {
            const list = this.liveSent.get(host) ?? [];
            list.push({ surfaceId: conn.surfaceId, chatId: event.chatId, at: Date.now() });
            if (list.length > 50) list.shift();
            this.liveSent.set(host, list);
          }
        }
        return;
      }
      case 'patch.terminal.open': {
        // spec/03 § Terminal sessions. A terminal is per-SURFACE, not per-chat:
        // stamp the originating surfaceId so the host streams stdout/stderr
        // back to this surface alone (onHostEvent's forSurfaceId path) rather
        // than fanning a shell's output out to every connected client.
        //
        // `open` is the ONLY terminal frame that names a host, so it is also
        // where this session's host is recorded for every later frame.
        this.terminalSessionHost.set(event.sessionId, event.hostId);
        this.terminalSessionSurface.set(event.sessionId, conn.surfaceId);
        const tagged: WireEvent = { ...event, forSurfaceId: conn.surfaceId };
        this.deps.hostLink.sendTo(event.hostId, conn.surfaceId, tagged);
        return;
      }
      case 'patch.host_search.request': {
        // spec/03 § Host search. Same reasoning as `patch.terminal.open`: a
        // search is per-SURFACE, and `request` is the only host-search frame
        // that names a host, so it is where this search's host is
        // recorded for the `cancel` that might follow.
        this.hostSearchHost.set(event.searchId, event.hostId);
        const tagged: WireEvent = { ...event, forSurfaceId: conn.surfaceId };
        this.deps.hostLink.sendTo(event.hostId, conn.surfaceId, tagged);
        return;
      }
      case 'patch.host_search.cancel': {
        // Route by SEARCH: no hostId of its own. An unknown searchId (never
        // opened here, or already finished) is dropped: the host-side
        // session is gone either way, so there is nothing left to cancel.
        const hostId = this.hostSearchHost.get(event.searchId);
        if (hostId === undefined) return;
        this.hostSearchHost.delete(event.searchId);
        const tagged: WireEvent = { ...event, forSurfaceId: conn.surfaceId };
        this.deps.hostLink.sendTo(hostId, conn.surfaceId, tagged);
        return;
      }
      case 'patch.terminal.input':
      case 'patch.terminal.signal':
      case 'patch.terminal.resize':
      case 'patch.terminal.close': {
        // Route by SESSION: the shell lives on exactly one host and these
        // frames carry no hostId of their own. Falling through to the link's
        // account-default host would deliver a host-A session's keystrokes
        // to host B. NO FALLBACK — an unknown session is refused to the surface
        // that sent it.
        const hostId = this.terminalSessionHost.get(event.sessionId);
        if (hostId === undefined) {
          slog.warn(
            { type: event.type, sessionId: event.sessionId },
            'terminal frame for a session this server never opened; refusing',
          );
          conn.socket.send(
            encode({
              type: 'patch.terminal.error',
              sessionId: event.sessionId,
              code: 'unknown_session',
              message: `no terminal session ${event.sessionId}`,
            }),
          );
          return;
        }
        if (event.type === 'patch.terminal.close') {
          this.terminalSessionHost.delete(event.sessionId);
          this.terminalSessionSurface.delete(event.sessionId);
        }
        const tagged: WireEvent = { ...event, forSurfaceId: conn.surfaceId };
        this.deps.hostLink.sendTo(hostId, conn.surfaceId, tagged);
        return;
      }
      case 'chat.history_request': {
        if (event.after !== undefined && event.before !== undefined) {
          this.sendControlError(
            conn,
            'invalid_frame',
            'chat.history_request: at most one of after and before',
            event.chatId,
          );
          return;
        }
        this.watchFromHistory(conn, event);
        return;
      }
      case 'feed.resume': {
        const registry = this.deps.chatRegistry;
        const latest = registry.feedPosition();
        if (event.after === undefined || event.after > latest) {
          // Nothing to continue from: the device reloads the chat index.
          conn.socket.send(encode({ type: 'feed.reset', feedPos: latest }));
        } else {
          for (const row of registry.changedSince(event.after)) {
            const state = registry.stateEventFor(row.chatId);
            if (state) conn.socket.send(encode(state));
          }
        }
        conn.followedChats = new Set(event.follow.map((f) => f.chatId));
        this.follow(conn, event.follow);
        return;
      }
      case 'feed.follow': {
        const before = conn.followedChats ?? new Set<string>();
        const now = new Set(event.follow.map((f) => f.chatId));
        conn.followedChats = now;
        for (const chatId of [...conn.watchedChats])
          if (!now.has(chatId)) conn.watchedChats.delete(chatId);
        // Every chat newly followed is caught up from the position the device
        // holds, even one this socket was already watching: a chat a device
        // acted on (unarchived, pinned, sent to) is watched from that moment,
        // but watching sends only what happens next, never what the device
        // has not got. A chat it already followed was caught up when it was.
        this.follow(
          conn,
          event.follow.filter((f) => !before.has(f.chatId)),
        );
        return;
      }
      case 'hello': {
        slog.warn({}, 'unexpected hello after auth');
        serverClose(conn.socket, CLOSE_BAD_FRAME, 'duplicate hello');
        return;
      }
      // Frames that should never arrive surface→server are an immediate close.
      default: {
        slog.warn({ type: event.type }, 'rejecting surface→server frame of disallowed type');
        serverClose(conn.socket, CLOSE_BAD_FRAME, 'frame type not valid surface→server');
        return;
      }
    }
  }

  /** Can this host run an ACP agent's own sign-in (`host.host.acpLogin`)? */
  hostAcpLogin(hostId: string): boolean {
    return this.lastHostReport.get(hostId)?.acpLogin === true;
  }

  /** Does this host take `manager.finished_run`? Undefined until it has described itself. */
  hostManagerFinished(hostId: string): boolean | undefined {
    const report = this.lastHostReport.get(hostId);
    return report === undefined ? undefined : report.managerFinished === true;
  }

  /** Does this host honour Clear (`chat.rotate_request.carry: false`)? */
  hostManagerClear(hostId: string): boolean {
    return this.lastHostReport.get(hostId)?.managerClear === true;
  }

  // ---- host → surfaces ----

  private onHostEvent(event: WireEvent, fromHostId: string | null): HostFrameVerdict {
    // The host spoke: whatever was sent before this reached a live socket.
    if (fromHostId !== null) this.liveSent.delete(fromHostId);
    if (event.type === 'voice.calls') {
      if (fromHostId === null) {
        this.deps.logger.error('ws-hub: voice.calls arrived without a sending host; dropped');
        return;
      }
      const reported = new Set(event.calls.map((c) => c.sessionId));
      for (const [sessionId, hostId] of this.endedCalls) {
        if (hostId !== fromHostId) continue;
        // Reported again: the host has not ended it yet, so say so once more.
        if (reported.has(sessionId)) {
          this.deps.hostLink.sendTo(hostId, 'server', {
            type: 'voice.end_call_request',
            chatId: event.calls.find((c) => c.sessionId === sessionId)!.chatId,
            sessionId,
            requestId: `server-${sessionId}`,
          });
        } else this.endedCalls.delete(sessionId);
      }
      this.liveCalls.set(
        fromHostId,
        new Map(
          event.calls.filter((c) => !this.endedCalls.has(c.sessionId)).map((c) => [c.sessionId, c]),
        ),
      );
      this.sendToAll(this.voiceCallsSnapshot());
      return;
    }
    if (event.type === 'voice.call') {
      if (fromHostId === null) {
        this.deps.logger.error(
          { sessionId: event.sessionId },
          'ws-hub: voice.call arrived without a sending host; dropped',
        );
        return;
      }
      const { type: _type, active, ...call } = event;
      let calls = this.liveCalls.get(fromHostId);
      if (active) {
        // A call a surface has ended is not re-announced into the live set, and
        // its host, which opened it after the end was sent, is told again.
        if (this.endedCalls.has(call.sessionId)) {
          this.deps.hostLink.sendTo(fromHostId, 'server', {
            type: 'voice.end_call_request',
            chatId: call.chatId,
            sessionId: call.sessionId,
            requestId: `server-${call.sessionId}`,
          });
          return;
        }
        if (!calls) this.liveCalls.set(fromHostId, (calls = new Map()));
        calls.set(call.sessionId, call);
      } else {
        calls?.delete(call.sessionId);
        this.endedCalls.delete(call.sessionId);
      }
    }
    if (event.type === 'host.chat_facts' && event.complete === true) {
      this.recordHostReturn(event.hostId);
    }
    if (event.type === 'host.restarting') {
      this.hostAway.announceRestart(event.hostId);
      return;
    }
    // A host rolled an update back: its own record of why. Logged at error so it
    // is visible; not forwarded to surfaces.
    if (event.type === 'host.update_failed') {
      this.deps.logger.error(
        {
          hostId: event.hostId,
          from: event.from,
          to: event.to,
          at: event.at,
          reason: event.reason,
        },
        'host update rolled back: the new version did not come up healthy',
      );
      return;
    }
    // The server is the log of record (spec/01 § Message log): a finished event
    // is written before anything is broadcast, so what a surface sees live is
    // already on the server's disk. `HostIngest` decides what it became: a resend
    // of one the record holds is not broadcast again, a side branch's entry is
    // kept and not drawn, and one that contradicts the record is refused, which
    // the link answers by not acknowledging it.
    if (this.deps.ingest) {
      const result = this.deps.ingest.record(event);
      if (result.verdict === 'refused') return 'refused';
      if (!result.broadcast) return;
    }
    // The provider's own id stays in the record; surfaces are never sent it.
    event = forSurfaces(event);
    // Host↔server-only frames are consumed by a server-side bridge and never
    // relayed onward. `patch.artifact.publish_request` carries a whole HTML
    // page and a chatId, so without this it would fan out to every watching
    // surface (spec/03 § Artifacts: "Never fanned out to surfaces").
    // `patch.host_files.response` is answered over REST to the one caller that
    // asked (spec/03 § Host files); relaying it would put a file's whole
    // content on every connected surface. So is `patch.chat_move.response`,
    // which can carry a whole chat.
    // `patch.host_keys.response` carries no key value, but it is one caller's
    // answer (spec/02 § Provider keys); everyone else learns from `host.host`.
    if (
      event.type === 'patch.artifact.publish_request' ||
      event.type === 'patch.artifact.publish_response' ||
      // Pad file bundles and answers: consumed by the pads bridge (spec/14 § Pads).
      event.type === 'patch.pad.request' ||
      event.type === 'patch.pad.response' ||
      // Shared-accounts asks and answers: consumed by the accounts bridge.
      event.type === 'patch.accounts.request' ||
      event.type === 'patch.accounts.response' ||
      event.type === 'patch.api.request' ||
      event.type === 'patch.api.response' ||
      event.type === 'patch.events.subscribe' ||
      event.type === 'patch.events.unsubscribe' ||
      event.type === 'patch.events.event' ||
      event.type === 'patch.host_files.response' ||
      // A tool's UI and its results are one caller's answer, never fanned out.
      event.type === 'patch.mcp_app.response' ||
      // The summary is answered over REST to the one caller that asked.
      event.type === 'patch.link_summary.response' ||
      event.type === 'patch.chat_move.response' ||
      // Replacing a host: answered to the route that asked (spec/11 § Replacing a host).
      event.type === 'patch.folders_check.response' ||
      event.type === 'patch.chat_adopt.response' ||
      // Bedrock (spec/10): a profile check answers the route that asked; spend is the server's to keep.
      event.type === 'patch.aws_profile_check.response' ||
      event.type === 'host.account_spend' ||
      // A host's question to the server-run queue is answered by the server alone.
      event.type === 'patch.queue_pull.request' ||
      // History the record lacked, sent once: kept, never shown as new.
      event.type === 'host.record_import' ||
      // Turn boundaries are the record's and the status's, never drawn.
      event.type === 'chat.turn_started' ||
      event.type === 'chat.turn_ended' ||
      // Shared settings (spec/03 § Settings): consumed by the settings service.
      // `settings.secret_update`, `settings.adopt.response` and
      // `settings.account_signed_in` carry credential values; surfaces learn the
      // outcome from `settings.changed`, which never does.
      event.type === 'settings.applied' ||
      event.type === 'settings.secret_update' ||
      event.type === 'settings.adopt.response' ||
      event.type === 'settings.account_signed_in' ||
      // An ACP agent's sign-in on a host: surfaces read it from the server's REST.
      event.type === 'acp.login_update' ||
      event.type === 'web_bot_auth.sign_request' ||
      event.type === 'web_bot_auth.sign_response' ||
      // Health reports are consumed by the host-health tracker, which uses them
      // to explain a host going offline (spec/03 § Host health).
      event.type === 'host.health'
    ) {
      return;
    }
    // A session that has ended can no longer be addressed — forget which
    // host it was on so a stale id is refused rather than mis-routed.
    if (event.type === 'patch.terminal.exit') {
      this.terminalSessionHost.delete(event.sessionId);
      this.terminalSessionSurface.delete(event.sessionId);
    }
    if (event.type === 'patch.host_search.done') {
      this.hostSearchHost.delete(event.searchId);
    }
    // Cache each host's self-description and per-backend credential state so a
    // late-joining surface gets them inside its auth.ok greeting (a host only
    // emits them on link auth and on change).
    if (event.type === 'host.host') {
      this.lastHostReport.set(event.hostId, event);
      this.deps.registry.markHostReported(event.hostId);
      this.hostLastSeenAt.set(event.hostId, Date.now());
      // The name and the Manager flag are SERVER-owned (spec/03: `host.rename` is
      // surface → server, `host.set_manager` server → host). Overwrite what the host
      // reported before any surface sees it, so a rename is not undone by the
      // host's next self-description and two hosts can never both claim
      // the Manager.
      event = this.withServerOwnedHostFields(event);
    }
    if (event.type === 'folders.list' || event.type === 'folders.updated') {
      // Cache per host so a late-joining surface gets the snapshot in its
      // greeting (see handleHello). `folders.updated` supersedes it: both carry
      // the COMPLETE list for that host.
      this.lastFolderList.set(event.hostId, {
        type: 'folders.list',
        hostId: event.hostId,
        roots: event.roots,
        recent: event.recent,
      });
    }
    if (event.type === 'claude_settings.list' || event.type === 'claude_settings.updated') {
      // Cache per host so a late-joining surface gets the snapshot in its
      // greeting (see handleHello). `claude_settings.updated` supersedes it:
      // both carry the COMPLETE state for that host.
      this.lastClaudeSettings.set(event.hostId, {
        type: 'claude_settings.list',
        hostId: event.hostId,
        settingsJson: event.settingsJson,
        memories: event.memories,
      });
    }
    // Automations sidebar group (spec/14 § Sidebar): a `spawn`-fired chat's
    // jobId must reach LIVE surfaces on the very `chat.spawned` frame, not
    // just via a later REST refetch. `chatRegistry.observe` is subscribed to
    // the host link before this hub (see app.ts wiring order), so by the
    // time this handler runs for the SAME event the mirror already has the
    // link recorded (spec/08 § Action) — read it back rather than
    // re-deriving it here.
    // The status is the server's (spec/12 § Chat status): the mirror has
    // already derived it from this very frame.
    if (event.type === 'chat.state') {
      const row = this.deps.chatRegistry.get(event.chatId);
      const chatStatus = row?.chatStatus;
      if (chatStatus) event = { ...event, chatStatus };
      if (row?.feedPos !== undefined) event = { ...event, feedPos: row.feedPos };
      // Server-owned links (spec/04 § Provider switches): a host never sends them.
      if (row?.continuedFrom !== undefined) event = { ...event, continuedFrom: row.continuedFrom };
      if (row?.continuedIn !== undefined) event = { ...event, continuedIn: row.continuedIn };
    }
    // So the first page of a chat's history carries what is running (spec/03 § Chat history).
    if (event.type === 'chat.running') {
      if (event.items.length === 0 && event.problems === undefined)
        this.running.delete(event.chatId);
      else this.running.set(event.chatId, event);
    }
    if (event.type === 'chat.spawned') {
      const feedPos = this.deps.chatRegistry.get(event.chatId)?.feedPos;
      if (feedPos !== undefined) event = { ...event, feedPos };
      const jobId = this.deps.chatRegistry.get(event.chatId)?.jobId;
      if (jobId) {
        event = { ...event, jobId };
      }
    }
    if (event.type === 'host.account') {
      let perBackend = this.lastAccountReport.get(event.hostId);
      if (!perBackend) {
        perBackend = new Map();
        this.lastAccountReport.set(event.hostId, perBackend);
      }
      perBackend.set(event.backendId, event);
    }
    // What surfaces are about to see, for the host-link event relay. Addressed
    // (per-surface) frames are not account events and are not tapped.
    if (!('forSurfaceId' in event)) {
      for (const tap of this.eventTaps) tap(event);
    }
    // Addressed events: route only to the requesting surface.
    if (
      'forSurfaceId' in event &&
      typeof (event as { forSurfaceId?: unknown }).forSurfaceId === 'string'
    ) {
      const targetId = (event as { forSurfaceId: string }).forSurfaceId;
      const { forSurfaceId: _strip, ...rest } = event as WireEvent & { forSurfaceId?: string };
      void _strip;
      const sent = this.sendToConns(targetId, rest as WireEvent);
      if (sent === 0) {
        // An addressed event with nowhere to go. A surface that disconnects
        // while its request is in flight (phone backgrounded, tab closed) is
        // routine, and it resyncs on reconnect — that is a warning. The one
        // exception is `chat.input_ack`: a drop there leaves a surface stuck
        // on "Sending…", so it stays at ERROR with the surfaces we DO hold.
        const level = event.type === 'chat.input_ack' ? 'error' : 'warn';
        this.deps.logger[level](
          {
            type: event.type,
            targetId,
            connectedSurfaceIds: Array.from(this.surfaces.keys()),
          },
          'addressed event undeliverable: no live socket for surface; dropping',
        );
      }
      return;
    }

    if ('chatId' in event && typeof event.chatId === 'string') {
      const chatId: string = event.chatId;
      const isDetail = DETAIL_LEVEL_EVENT_TYPES.has(event.type);
      const wire = encode(event);
      let fanout = 0;
      for (const conn of this.allConns()) {
        if (isDetail && !conn.watchedChats.has(chatId)) continue;
        conn.socket.send(wire);
        fanout++;
      }
      this.deps.logger.debug(
        { type: event.type, chatId, fanout, isDetail },
        'fanout chat-scoped event',
      );
      return;
    }

    // Account-scoped (notifications, daemon.online/offline, etc.)
    const wire = encode(event);
    for (const conn of this.allConns()) {
      conn.socket.send(wire);
    }
  }

  /** The last Claude Code settings + memory snapshot this host published. */
  claudeSettingsFor(hostId: string): ClaudeSettingsListEvent | undefined {
    return this.lastClaudeSettings.get(hostId);
  }

  // ---- introspection (used by /api/presence) ----

  connectedSurfaceIds(): string[] {
    return Array.from(this.surfaces.keys());
  }

  /** Public: list connected surfaces with their kinds. Used by notification router. */
  listConnectedSurfaces(): { surfaceId: string; accountId: string; surfaceKind: string }[] {
    return Array.from(this.surfaces.values(), (conns) => [...conns][0]!).map((c) => ({
      surfaceId: c.surfaceId,
      accountId: c.accountId,
      surfaceKind: c.surfaceKind,
    }));
  }

  /**
   * spec/10 ## Revocation — terminate a live WebSocket for a revoked surface.
   * Sends `auth.revoked` then closes with CLOSE_AUTH_FAILED. The registry
   * record is the source of truth for revocation (set before this is called);
   * this severs any currently-open socket so the surface can't keep relaying.
   * Returns true if a live connection was found and closed.
   */
  terminateSurface(surfaceId: string, reason = 'surface revoked'): boolean {
    const conns = this.connsFor(surfaceId);
    if (conns.length === 0) return false;
    // EVERY window of a revoked surface is severed, not just the newest.
    for (const conn of conns) {
      try {
        conn.socket.send(encode({ type: 'auth.revoked', reason }));
      } catch {
        // ignore — closing anyway
      }
      try {
        serverClose(conn.socket, CLOSE_AUTH_FAILED, reason);
      } catch {
        // ignore — socket may already be gone
      }
    }
    // `close` handler removes from surfaces + presence; do it eagerly too so a
    // synchronous caller observes the removal immediately.
    this.surfaces.delete(surfaceId);
    this.deps.presence.offline(conns[0]!.accountId, surfaceId);
    return true;
  }

  /** Send an event to a single surface by id. Returns true if delivered. */
  sendToSurface(surfaceId: string, event: WireEvent): boolean {
    return this.sendToConns(surfaceId, event) > 0;
  }

  /**
   * Send to all surfaces whose kind is in `surfaceKinds`. Returns count
   * delivered. Used by the call orchestrator (group 12 DX-3) so only
   * ringer-capable surfaces (mobile + desktop per spec/09) receive
   * `chat.call_request` — terminal/web/voice-device sit out of the ring.
   */
  sendToKinds(surfaceKinds: ReadonlySet<SurfaceKind>, event: WireEvent): number {
    let count = 0;
    const wire = encode(event);
    for (const conn of this.allConns()) {
      if (!surfaceKinds.has(conn.surfaceKind)) continue;
      try {
        conn.socket.send(wire);
        count++;
      } catch {
        // ignore write failures — caller does its own retry/log
      }
    }
    return count;
  }

  /** Send to all surfaces of a given kind. Returns count delivered. */
  sendToKind(
    surfaceKind: string,
    event: WireEvent,
    allow?: (surfaceId: string) => boolean,
  ): number {
    let count = 0;
    const wire = encode(event);
    for (const conn of this.allConns()) {
      if (conn.surfaceKind !== surfaceKind) continue;
      if (allow && !allow(conn.surfaceId)) continue;
      try {
        conn.socket.send(wire);
        count++;
      } catch {
        // ignore write failures — caller does its own retry/log
      }
    }
    return count;
  }

  /**
   * A host was removed from the account (`DELETE /api/hosts/:hostId`):
   * forget everything cached about it — its self-description, account and
   * folder/settings reports, last-seen time and terminal routes — so no later
   * greeting replays it, and tell every connected surface `host.removed` so
   * its host list drops it now. A surface that was not connected learns it
   * from its next `auth.ok`, whose roster no longer names the host.
   */
  removeHost(hostId: string): number {
    this.lastHostReport.delete(hostId);
    this.lastAccountReport.delete(hostId);
    this.hostLastSeenAt.delete(hostId);
    this.lastFolderList.delete(hostId);
    this.lastClaudeSettings.delete(hostId);
    this.endCallsOnHost(hostId);
    this.endTerminalSessionsOnHost(hostId);
    for (const [searchId, host] of this.hostSearchHost.entries()) {
      if (host === hostId) this.hostSearchHost.delete(searchId);
    }
    return this.sendToAll({ type: 'host.removed', hostId });
  }

  /**
   * Re-publish every host's self-description after the Manager host moved
   * without anyone choosing it (the Manager host was removed), so exactly one
   * host reads as running the Manager on every surface.
   */
  republishAllHosts(): void {
    for (const hostId of this.registeredHostIds()) this.republishHost(hostId);
  }

  private readonly eventTaps = new Set<(event: WireEvent) => void>();

  /** Observe every account-scoped event headed for surfaces. Returns unsub. */
  onBroadcast(tap: (event: WireEvent) => void): () => void {
    this.eventTaps.add(tap);
    return () => this.eventTaps.delete(tap);
  }

  /** Send to all connected surfaces. Returns count delivered. */
  sendToAll(event: WireEvent): number {
    let count = 0;
    const wire = encode(event);
    for (const conn of this.allConns()) {
      try {
        conn.socket.send(wire);
        count++;
      } catch {
        // ignore
      }
    }
    return count;
  }
}
