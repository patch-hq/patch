// React Native WebSocket client. Mirrors packages/web/src/api/ws.ts but
// uses RN's AppState API (no DOM `document.visibility`).
//
// Spec/05 line 71: surface emits `surface.heartbeat` every 10s while
// foregrounded. History is read only from the server (`chat.history_request`
// and the account feed, spec/03); a host is never asked. NO FALLBACK on auth —
// bad/missing JWT throws at hello-time.

import { answerDeviceLogRequest, applyDeveloperLogging, devLog } from '../lib/devLog';
import { helloFrame } from '../lib/hello';
import { isVoiceApp } from '../lib/appVariant';
import { voiceFollowIds } from '../voice/follow';
import { useVoiceStore } from '../stores/voiceStore';
import { holdRefusalWhileCheckingLink } from '../lib/credentialLink';
import { ensureDeviceKey, renewCredential } from '../lib/renewCredential';
import { handlePhoneControl } from '../lib/phoneControl';
import { createSpeechEngineReporter, type SpeechEngineReporter } from '@patch/wire/direct-call';
import { currentSpeechEngines } from '../lib/directCall';
import { useNotificationsStore } from '../stores/notificationsStore';
import { useTimersStore } from '../stores/timersStore';
import { useCardsStore } from '../stores/cardsStore';
import { dismissStoppedTimerNotifications } from '../lib/timerNotifications';
import { useViewPositionStore } from '../stores/viewPositionStore';
import { AppState, type AppStateStatus, type NativeEventSubscription } from 'react-native';
import {
  FEED_CATCH_UP_REQUEST_ID,
  FEED_LAST_SCREEN_REQUEST_ID,
  CLOSE_CLIENT_TOO_OLD,
  compareBuildVersions,
  CLOSE_SERVER_RESTARTING,
  RESTART_RETRY_MS,
  RESTART_WINDOW_MS,
  decodeCompat,
  HistoryLedger,
  isDurable,
  type HistoryRequest,
  restartingVersion,
  type WireEvent,
  errorCopy,
  MIN_SERVER_PROTOCOL,
  cannotRenewDetail,
  RENEWAL_PROTOCOL,
  SESSION_EXPIRED,
  verdictOfClose,
  verdictOfFrame,
  signalLinkBack,
  type CredentialVerdict,
} from '@patch/wire';
import { clearCredential, loadCredential, store as feedStore } from '../lib/credential';
import { lastCommitTiming, useChatStore } from '../stores/chatStore';
import { roster, subscribe } from '../stores/rosterIndex';
import { noteCrumb } from '../lib/stallWatchdog';
import {
  dropTranscript,
  heldChatIds,
  heldSpan,
  saveEvents,
  saveResolution,
  type HeldTranscript,
} from '../lib/transcriptCache';
import { growChatWindow } from '../lib/chatWindow';
import { useFolderStore } from '../stores/folderStore';
import { useMemoriesStore } from '../stores/memoriesStore';
import { useSettingsStore } from '../stores/settingsStore';
import { usePresenceStore } from '../stores/presenceStore';
import { useSignInStore } from '../stores/signInStore';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore';
import { useTerminalStore } from '../stores/terminalStore';
import { speakInterrupt } from '../lib/speakInterrupt';
import { useUiStore } from '../stores/uiStore';
import { observeDelivery, outbox } from '../lib/outbox';
import { useComposerDraftStore } from '../lib/composerDraft';
import { useNewChatDraftStore } from '../stores/newChatDraftStore';
import { useTasksStore } from '../stores/tasksStore';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker';
import { callCommands } from '../lib/callCommands';
import { callSurface } from '../lib/callSurface';
import { playCallSound } from '../lib/callSounds';
import { mobileBuildInfo } from '../lib/buildInfo';
import { refreshRoster } from '../lib/rosterRefresh';
import { wsUrl } from '../config';
import { updateTooOldClient } from '../lib/clientTooOld';

/**
 * Say ONCE, per distinct thing, that we ignored something from a newer sender
 * (spec/03 § Forward compatibility). `chat.state` arrives constantly, so a line
 * per frame would bury the log; the durable record is `wireCompatStats()`,
 * which the diagnostics screen reports.
 */
const compatSeen = new Set<string>();
function noteFirstSight(what: string): void {
  if (compatSeen.has(what)) return;
  compatSeen.add(what);
  console.warn(`[patch] wire: ignoring unknown ${what} — this surface is behind the host`);
}

/**
 * A frame this app cannot read at all (spec/03 § Compatibility contract). Said
 * once per event type, never per frame; every one is counted in
 * `wireCompatStats().unreadable` for the diagnostics screen. Which side is
 * behind decides what the user is told: this app older than the server means
 * an update is waiting for it (and one is looked for); otherwise the host that
 * sent the frame is out of step and updates on its own.
 */
const unreadableSaid = new Set<string>();
function onUnreadableFrame(
  err: Error,
  data: string,
  serverVersion: string | undefined,
  update: () => void,
): void {
  let type = '<invalid JSON>';
  try {
    const t = (JSON.parse(data) as { type?: unknown }).type;
    type = typeof t === 'string' ? t.slice(0, 64) : '<no type>';
  } catch {
    // stays <invalid JSON>
  }
  console.error(`wire decode: a ${type} frame could not be read: ${err.message}`);
  if (unreadableSaid.has(type)) return;
  unreadableSaid.add(type);
  const mine = mobileBuildInfo().version;
  const order = compareBuildVersions(mine, serverVersion);
  const behind = order !== null && order < 0;
  if (behind) update();
  useUiStore.getState().pushError(errorCopy.title('versionMismatch'), {
    detail: behind
      ? `A ${type} message could not be read: this app (${mine}) is older than the server (${serverVersion}). Looking for an update.`
      : `A ${type} message could not be read: ${err.message}. The host that sent it is probably on a different version; it updates on its own.`,
  });
}

/**
 * The protocol an `auth.ok` states when it is below `MIN_SERVER_PROTOCOL`, else
 * null. Read from the raw frame, before decoding: an older server's messages
 * are exactly what this app cannot decode (its `settings.changed` lacks fields
 * this build requires), so the greeting is checked before any of them is read.
 */
export function olderServerProtocol(data: string): number | null {
  if (!data.includes('"auth.ok"')) return null;
  let frame: { type?: unknown; protocol?: unknown };
  try {
    frame = JSON.parse(data) as typeof frame;
  } catch {
    return null;
  }
  if (frame.type !== 'auth.ok') return null;
  // A greeting with no protocol predates the field.
  const protocol = typeof frame.protocol === 'number' ? frame.protocol : 0;
  return protocol < MIN_SERVER_PROTOCOL ? protocol : null;
}

/** The toast condition for a server below `MIN_SERVER_PROTOCOL`; ended by a current server's greeting or `close()`. */
const SERVER_TOO_OLD = 'serverTooOld';
function sayServerTooOld(protocol: number): void {
  console.error(`[ws] server speaks protocol ${protocol}; this app needs ${MIN_SERVER_PROTOCOL}`);
  useUiStore.getState().pushError(errorCopy.title('serverTooOld'), {
    detail:
      'This server is older than this app supports. Update the Patch server; the app reconnects once it has.',
    condition: SERVER_TOO_OLD,
  });
}

/**
 * The credential ran out and the server is below RENEWAL_PROTOCOL, so it cannot
 * renew it. Nothing on the phone is wrong: it keeps its pairing, says so once
 * (the same condition as an older server) and dials slowly until it is updated.
 */
function sayCannotRenew(protocol: number): void {
  console.error(
    `[ws] credential expired; server speaks protocol ${protocol}, renewal needs ${RENEWAL_PROTOCOL}`,
  );
  useUiStore.getState().pushError(errorCopy.title('serverTooOld'), {
    detail: cannotRenewDetail('phone'),
    condition: SERVER_TOO_OLD,
  });
}

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
export const HEARTBEAT_INTERVAL_MS = 10_000;
/**
 * Dead-link watchdog window. The server answers every `surface.heartbeat` with
 * a `surface.heartbeat_ack`; once one has been seen on a socket, NO inbound
 * frame for this long means the link is dead even though the socket still
 * reports OPEN (a server or host that went away without a close frame). 30s =
 * three missed heartbeat cycles, the same window the web client uses.
 */
export const HEARTBEAT_LIVENESS_TIMEOUT_MS = 30_000;
/**
 * A dial that has neither opened nor failed by now is abandoned and redialled.
 * A restarting server or proxy can accept the TCP connection and never finish
 * the upgrade, leaving the socket CONNECTING with no close ever coming — no
 * retry, so the app sits on its reconnecting treatment for ever.
 */
export const CONNECT_TIMEOUT_MS = 15_000;
/**
 * How long inbound store events are gathered before being committed together
 * (see `queueForStore`). One frame: long enough that a history burst —
 * 500+ events inside half a second on a busy chat — collapses into a couple of
 * dozen commits instead of 500+, short enough that a single live message still
 * lands within the same frame it arrived in.
 */
export const STORE_BATCH_MS = 16;
/**
 * How long the link must be down, with the app in the FOREGROUND, before the
 * amber banner says so (spec/12 § Surface connection state model). Android
 * drops the socket while the app is backgrounded, so every open used to flash
 * "Reconnecting…" for the second the reconnect took. A real outage outlasts
 * this; a resume reconnect does not. The true state is never delayed —
 * `connection` flips on the close itself, for diagnostics and controls.
 */
export const DISCONNECT_GRACE_MS = 3000;
/**
 * How long an outage must last, foreground, before it is called a lost server
 * rather than a reconnect (spec/12 § Server lost). The banner changes wording.
 */
export const SERVER_LOST_MS = 60_000;
/** How often a phone the server refused as too old dials again (and re-checks for its update). */
export const TOO_OLD_RETRY_MS = 60_000;

type TimerHandle = ReturnType<typeof setTimeout>;

export class PatchWs {
  private speechEngines: SpeechEngineReporter | null = null;
  private ws: WebSocket | null = null;
  private backoff = INITIAL_BACKOFF_MS;
  /** Until when redials stay fast after a going-away notice (0 = not restarting). */
  private restartingUntil = 0;
  private reconnectTimer: TimerHandle | null = null;
  private connectTimer: TimerHandle | null = null;
  /** Epoch ms of the last inbound frame on the current socket (watchdog input). */
  private lastInboundAt = 0;
  /** The server's build, from its last `auth.ok`, for saying which side is behind. */
  private serverVersion: string | undefined = undefined;
  /** This socket's greeting was from a server below `MIN_SERVER_PROTOCOL`: nothing more is read from it. */
  private serverTooOld = false;
  /** True once the current socket has received a heartbeat ack (arms the watchdog). */
  private pongSupported = false;
  private heartbeatTimer: TimerHandle | null = null;
  /** Running while a foreground outage is inside its grace period. */
  private outageTimer: TimerHandle | null = null;
  /** Running while a visible outage heads for `SERVER_LOST_MS`. */
  private lostTimer: TimerHandle | null = null;
  private closed = false;
  /** What `auth.expired` said on this socket: its close is read by it, whatever reason the close carries. */
  private frameVerdict: CredentialVerdict | null = null;
  /** A renewal is in flight; another expiry waits for it. */
  private renewing = false;
  private url: string;
  private appStateSub: NativeEventSubscription | null = null;
  private currentAppState: string | null | undefined = AppState.currentState;
  /** Store events received but not yet committed — see `queueForStore`. */
  private storeQueue: WireEvent[] = [];
  private storeFlushTimer: TimerHandle | null = null;
  /** What this device holds of each chat's history; outlives sockets, which only forget what they asked. */
  readonly history = new HistoryLedger({ seed: heldSpan });
  /** True once this client has been greeted; later greetings are reconnects. */
  private greeted = false;
  /**
   * spec/05 § Handover — the server sends the current view position right
   * after `auth.ok`. That one is a snapshot of something that may have happened
   * while the socket was down, not a live move, and is decided differently.
   */
  private positionSnapshotDue = false;
  /**
   * The chats the server was last told this phone follows, on this socket
   * (`feed.resume` / `feed.follow`, spec/03 § Account feed). `null` until the
   * feed has been resumed on the current connection.
   */
  private followed: Set<string> | null = null;
  /** Coalesces store changes into one `feed.follow` check. */
  private followTimer: TimerHandle | null = null;
  private storeUnsub: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  static default(): PatchWs {
    return new PatchWs(wsUrl());
  }

  connect(): void {
    // Already started (and not closed since): a second call would open a second
    // socket whose frames are applied twice, and lose the first app-state
    // listener so `close()` could never remove it.
    if (this.appStateSub !== null) return;
    this.closed = false;
    this.openOnce();
    this.appStateSub = AppState.addEventListener('change', this.handleAppState);
    // Opening or leaving a chat, and the list changing, change what this
    // phone follows; the server hears about it with `feed.follow`.
    const unsubStore = useChatStore.subscribe((now, prev) => {
      if (now.activeChatId !== prev.activeChatId || now.timelines !== prev.timelines)
        this.scheduleFollowSync();
    });
    const unsubRecent = subscribe('recent', () => this.scheduleFollowSync());
    // Patch Voice follows the chat it is calling, so a call starting or ending changes it.
    const unsubCall = useVoiceStore.subscribe((now, prev) => {
      if (isVoiceApp() && now.activeSession?.chatId !== prev.activeSession?.chatId)
        this.scheduleFollowSync();
    });
    this.storeUnsub = () => {
      unsubStore();
      unsubRecent();
      unsubCall();
    };
  }

  close(): void {
    this.closed = true;
    // Whatever this link found wrong with its server is no longer this app's to report.
    useUiStore.getState().endCondition(SERVER_TOO_OLD);
    this.clearConnectTimer();
    this.storeUnsub?.();
    this.storeUnsub = null;
    if (this.followTimer !== null) {
      clearTimeout(this.followTimer);
      this.followTimer = null;
    }
    this.followed = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    // Commit anything still waiting on the batch timer — events that were
    // received are events the user must see, and the timer is about to be
    // cancelled.
    if (this.storeFlushTimer !== null) {
      clearTimeout(this.storeFlushTimer);
      this.storeFlushTimer = null;
    }
    this.flushStoreQueue();
    this.stopHeartbeat();
    this.clearOutage();
    this.appStateSub?.remove();
    this.appStateSub = null;
    this.ws?.close();
    this.ws = null;
    usePresenceStore.getState().setConnection('offline');
    // The WS is the only channel that carries host presence — once it is
    // gone we no longer know the host's state (spec/12 § connection model).
    usePresenceStore.getState().setHost('unknown');
    permissionDeliveryTracker.reset();
    callCommands.reset();
  }

  send(event: WireEvent): void {
    if (!this.ws || this.ws.readyState !== 1 /* OPEN */) {
      throw new Error('PatchWs: not connected');
    }
    this.ws.send(JSON.stringify(event));
  }

  /**
   * Best-effort send: silently no-ops when the socket isn't open. Used for
   * subscribe/heartbeat frames where a dropped frame is re-sent on reconnect
   * (the account feed re-subscribes every held chat).
   */
  safeSend(event: WireEvent): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(event));
  }

  private askHistory(request: HistoryRequest | null): void {
    if (request === null) return;
    // Patch Voice never asks for history: the server refuses `chat.history_request`
    // for its credential (spec/07 § Voice-only app), and a call needs only what is
    // said from here on.
    if (isVoiceApp()) return;
    this.ws?.send(JSON.stringify({ type: 'chat.history_request', ...request }));
  }

  /** The page before the earliest entry held, as the reader scrolls up. */
  loadEarlier(chatId: string): void {
    if (isVoiceApp()) return;
    if (!this.ws || this.ws.readyState !== 1) return;
    this.askHistory(this.history.earlier(chatId));
  }

  /**
   * The chats this phone follows: the chat on screen, the most recent on the
   * list, and every chat it holds a transcript of (spec/03 § Account feed,
   * spec/05 § Loading). Cheap — it reads no transcript — because it is
   * re-checked as the list changes.
   */
  private followIds(): Set<string> {
    if (isVoiceApp()) return voiceFollowIds(useVoiceStore.getState().activeSession?.chatId ?? null);
    const { chats, timelines, activeChatId } = useChatStore.getState();
    const ids = new Set<string>();
    if (activeChatId !== null) ids.add(activeChatId);
    for (const chatId of roster.recent()) ids.add(chatId);
    for (const chatId of heldChatIds()) if (chats[chatId] !== undefined) ids.add(chatId);
    for (const [chatId, timeline] of Object.entries(timelines)) {
      if (timeline.length > 0 && chats[chatId] !== undefined) ids.add(chatId);
    }
    return ids;
  }

  /** The followed chats with the position held in each. */
  private followList(ids: Set<string>): { chatId: string; after: number }[] {
    return [...ids].map((chatId) => ({ chatId, after: this.history.cursor(chatId) }));
  }

  /**
   * After every connect to a server that runs the feed: the last feed position
   * this phone holds, and the chats it follows with the position held in each.
   */
  private resumeFeed(): void {
    const ids = this.followIds();
    this.history.noteFollow(ids);
    this.followed = ids;
    const after = loadFeedPos();
    this.ws?.send(
      JSON.stringify({
        type: 'feed.resume',
        ...(after !== null ? { after } : {}),
        follow: this.followList(ids),
      }),
    );
  }

  private scheduleFollowSync(): void {
    if (this.followTimer !== null) return;
    this.followTimer = setTimeout(() => {
      this.followTimer = null;
      this.syncFollow();
    }, FOLLOW_SYNC_MS);
  }

  /**
   * Tell the server when the set of chats this phone follows has changed — a
   * chat opened, a new chat at the top of the list, one dropped off it — with
   * `feed.follow`, which replaces the set. Without it the server keeps the set
   * from connect time: a chat that became recent since gets no entries until
   * it is opened, and one that fell away keeps sending them.
   */
  syncFollow(): void {
    if (this.followed === null) return;
    if (!this.ws || this.ws.readyState !== 1) return;
    const ids = this.followIds();
    const followed = this.followed;
    if (ids.size === followed.size && [...ids].every((c) => followed.has(c))) return;
    this.history.dropWatch(ids);
    this.history.noteFollow([...ids].filter((chatId) => !followed.has(chatId)));
    this.followed = ids;
    this.ws.send(JSON.stringify({ type: 'feed.follow', follow: this.followList(ids) }));
  }

  /**
   * Ask the server for what a chat's history lacks (spec/03 § Chat history). The
   * request is also what subscribes this surface to the chat's live detail
   * events. `force` asks again though an ask is outstanding: after a return to
   * the foreground the socket may have lost frames without closing.
   */
  requestHistory(chatId: string, opts?: { force?: boolean }): void {
    if (isVoiceApp()) return;
    if (!this.ws || this.ws.readyState !== 1) return;
    this.flushStoreQueue();
    const request = this.history.forward(chatId, opts);
    if (request === null) return;
    this.askHistory(request);
    useChatStore.getState().setReplaying(chatId, true);
  }

  /** The cached track was wrong: forget what is held and read the chat again from the server. */
  restartHistory(chatId: string): void {
    dropTranscript(chatId);
    this.history.reset(chatId);
    useChatStore.getState().clearTimeline(chatId);
    this.requestHistory(chatId, { force: true });
  }

  /** Paint what the phone cached for a chat and record the span it covers. */
  restoreFromCache(chatId: string, held: HeldTranscript): void {
    const cuts = useChatStore.getState().applyEvents(held.events as WireEvent[]);
    this.history.restore(chatId, held.span);
    this.noteCuts(cuts);
  }

  /** Tell the server which chat is in front; with none, it stops watching every chat not followed. */
  reportFocus(chatId: string | null): void {
    this.safeSend({ type: 'chat.focus_change', chatId });
    if (chatId === null) this.history.dropWatch(this.followed ?? undefined);
  }

  private noteCuts(cuts: ReadonlyMap<string, number>): void {
    for (const [chatId, droppedBelow] of cuts) this.history.trimmed(chatId, droppedBelow);
  }

  private handleAppState = (next: AppStateStatus): void => {
    const prev = this.currentAppState;
    this.currentAppState = next;
    if (next !== 'active' && prev === 'active') {
      // Nobody is looking, and Android is about to drop the socket anyway —
      // an outage only counts while the app is on screen. Clearing a banner
      // already up is safe: if the link is still down on return, a fresh
      // grace period brings it back.
      this.clearOutage();
    }
    if (this.closed) return;
    if (next === 'active' && prev !== 'active' && (!this.ws || this.ws.readyState > 1)) {
      // Back on screen with no socket — the backgrounded app lost it. Dial
      // now rather than sitting out whatever backoff step was pending (up to
      // 30s, which WOULD outlast the grace), and start the grace from here:
      // a resume reconnect that lands within it never shows the banner.
      this.armOutage();
      this.reconnectNow();
      return;
    }
    if (!this.ws || this.ws.readyState !== 1) return;
    if (next === 'active' && prev !== 'active') {
      // The socket may have survived the background as a zombie, or live
      // events may have been throttled: re-read the roster on every return.
      void refreshRoster();
      this.safeSend({ type: 'surface.foregrounded' });
      // Live events for the open chat may have been throttled or lost while
      // backgrounded with the socket still OPEN. The roster refresh does not
      // touch the transcript, so ask again from the span held — forced, because
      // the earlier ask may be outstanding on a socket that lost the answer.
      // A reply that never arrived would otherwise stay missing until reopen.
      const { activeChatId } = useChatStore.getState();
      if (activeChatId !== null) this.requestHistory(activeChatId, { force: true });
      this.startHeartbeat();
    } else if (next !== 'active' && prev === 'active') {
      this.safeSend({ type: 'surface.backgrounded' });
      this.stopHeartbeat();
    }
  };

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    this.heartbeatTimer = setInterval(() => {
      this.safeSend({ type: 'surface.heartbeat' });
      this.checkLiveness();
    }, HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Detect a socket that is OPEN in name only. Once the server has acked a
   * heartbeat it acks every one, so a long gap in all inbound traffic means the
   * link is dead: force a reconnect rather than sit "connected" and frozen.
   */
  private checkLiveness(): void {
    if (!this.pongSupported) return;
    if (!this.ws || this.ws.readyState !== 1) return;
    if (Date.now() - this.lastInboundAt <= HEARTBEAT_LIVENESS_TIMEOUT_MS) return;
    console.warn('[ws] no traffic from the server, reconnecting');
    this.reconnectNow();
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private openOnce(): void {
    const cred = loadCredential();
    if (!cred) {
      // Nothing to authenticate with, so there is nothing to connect to. This
      // THREW, with a comment saying the caller should redirect to pairing —
      // and no caller did: `bootstrap()` calls `connect()` fire-and-forget, so
      // the throw went nowhere, no socket was ever opened, and the app sat on
      // its connecting/reconnecting treatment for ever while the server never
      // heard from it. Nothing on the wire to diagnose, because nothing went
      // out. It is the same terminal state as a refusal — unauthenticated, go
      // and link the device — just arrived at without asking the server.
      this.endUnauthenticated('this device is not linked yet', { clear: false });
      return;
    }
    // Only show the neutral 'connecting' treatment on a FIRST connect. Once we
    // have been connected and dropped we are 'reconnecting'/'offline' (amber)
    // and must keep that treatment through the reconnect attempts, not flash
    // back to the quiet initial state.
    const cur = usePresenceStore.getState().connection;
    if (cur !== 'reconnecting' && cur !== 'offline') {
      usePresenceStore.getState().setConnection('connecting');
    }

    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.pongSupported = false;
    this.lastInboundAt = Date.now();
    this.clearConnectTimer();
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.closed || this.ws !== ws || ws.readyState !== 0) return;
      console.warn('[ws] connect attempt timed out, redialling');
      this.reconnectNow();
    }, CONNECT_TIMEOUT_MS);

    // A new socket has heard nothing: whatever was asked on the old one is gone.
    this.history.socketClosed();
    // Nothing is followed on a new socket until `feed.resume` says so.
    this.followed = null;
    this.serverTooOld = false;
    ws.onopen = (): void => {
      devLog('link', 'socket open');
      this.clearConnectTimer();
      this.lastInboundAt = Date.now();
      // The backoff is NOT reset here: an accepted upgrade proves nothing. A
      // server that takes the socket and then drops it (rate limit, overload, a
      // refused hello) would be redialled once a second for ever. It starts
      // over on the server's greeting, `auth.ok`.
      const hello = helloFrame(cred);
      ws.send(JSON.stringify(hello));
      usePresenceStore.getState().setConnection('connected');
      this.clearOutage();
      // Connection forensics for the diagnostics screen (spec/12 § Connection
      // diagnostics screen): a link that has come up at least once is never
      // treated as "this surface can't connect at all".
      usePresenceStore.getState().noteWsOpen(this.url);

      // Every chat this surface holds is caught up by the account feed, resumed
      // from `auth.ok` (spec/03 § Account feed): nothing is asked chat by chat.
    };

    ws.onmessage = (msg: { data: unknown }): void => {
      // A socket already replaced (`reconnectNow`) can still deliver a frame it
      // had in flight. Handling it would answer on the successor, which may
      // still be CONNECTING, and `send` throws INVALID_STATE_ERR (#1951).
      if (this.ws !== ws || this.serverTooOld) return;
      this.lastInboundAt = Date.now();
      // A frame arriving is the network working again: requests it never carried run now.
      signalLinkBack();
      const data = typeof msg.data === 'string' ? msg.data : '';
      const olderServer = olderServerProtocol(data);
      if (olderServer !== null) {
        this.serverTooOld = true;
        sayServerTooOld(olderServer);
        ws.close();
        return;
      }
      let result: ReturnType<typeof decodeCompat>;
      try {
        // `decodeCompat`, not `decode`: a phone is the surface most likely to
        // be OLDER than the host — it was off, or offline, or simply has not
        // taken the OTA yet — and an additive field on `chat.state` must not
        // take the whole app down with a wall of banners (spec/03 § Forward
        // compatibility). A frame that is genuinely malformed still throws and
        // still gets a banner.
        result = decodeCompat(data);
      } catch (err) {
        onUnreadableFrame(err as Error, data, this.serverVersion, () => {
          void updateTooOldClient().catch((e: unknown) =>
            console.error('ws update:', (e as Error).message),
          );
        });
        return;
      }
      if (!result.ok) {
        // An event type this build has never heard of: dropped, counted in
        // `wireCompatStats()`, reported by the diagnostics screen. One banner
        // per frame would bury the app.
        noteFirstSight(`type ${result.type}`);
        return;
      }
      for (const path of result.tolerated) noteFirstSight(`field ${path}`);
      for (const value of result.unknownValues) noteFirstSight(`value ${value}`);
      if (result.event.type === 'auth.ok') this.serverVersion = result.event.serverVersion;
      if (result.event.type === 'surface.heartbeat_ack') {
        if (this.ws === ws) this.pongSupported = true;
        return;
      }
      this.dispatch(result.event);
    };

    ws.onclose = (ev?: { code?: number; reason?: string }): void => {
      devLog('link', 'socket closed', { code: ev?.code, reason: ev?.reason });
      // A socket already replaced (`reconnectNow` abandons the old one before
      // dialling) must not null out, or reschedule over, its successor.
      const current = this.ws === ws;
      if (current) this.clearConnectTimer();
      if (current) {
        this.ws = null;
        this.stopHeartbeat();
        useChatStore.getState().clearReplaying();
        // Nothing asked on this socket will be answered now.
        this.history.socketClosed();
      }
      // Record WHY, before the early return — a close during teardown is still
      // the last thing that happened to this socket (spec/12 § Connection
      // diagnostics screen). A failed connect attempt fires 'close' too, which
      // is what makes `failedAttempts` meaningful on a surface that has never
      // reached OPEN.
      usePresenceStore.getState().noteWsClose({
        code: ev?.code ?? 0,
        reason: ev?.reason ?? '',
        at: Date.now(),
      });
      if (this.closed || !current) return;
      // No exit frame comes down a dead socket: end the shells here so none
      // keeps claiming to be live.
      useTerminalStore.getState().interrupt('Connection lost, reconnecting');
      // A refusal (4401) is not a link that dropped. Retrying cannot fix it —
      // it just reports "reconnecting" for ever while the server has already
      // said no, leaving the user to diagnose it. End the session instead.
      // Only a refusal signs the phone out. An expired credential is renewed
      // and the pairing kept; a server that failed checking the hello is
      // dialled again like any dropped link (src/lib/hello.ts reads which).
      const verdict = this.frameVerdict ?? verdictOfClose(ev?.code, ev?.reason);
      this.frameVerdict = null;
      if (verdict?.kind === 'refused') {
        this.endUnauthenticated(verdict.reason);
        return;
      }
      if (verdict?.kind === 'expired') {
        this.renewAndRedial();
        return;
      }
      if (verdict?.kind === 'server too old') {
        // The pairing stays: the server is what needs updating.
        sayCannotRenew(verdict.protocol);
        this.serverTooOld = true;
      }
      // The server is too old for this app: nothing here can fix that, so say
      // it once (sayServerTooOld) and dial slowly until it has been updated.
      if (this.serverTooOld) {
        this.clearOutage();
        usePresenceStore.getState().setConnection('offline');
        this.scheduleReconnect(TOO_OLD_RETRY_MS);
        return;
      }
      // The hello was refused as too old: update (OTA, else a new APK) rather
      // than redial the same hello.
      if (ev?.code === CLOSE_CLIENT_TOO_OLD) {
        // Keep dialling, slowly. Stopping here left the phone "Offline" for
        // good when the OTA was not published yet at the moment of the refusal
        // (a host restart lands before its OTA does): nothing ever asked again.
        // Each refusal re-checks for the update, so the phone picks it up the
        // minute it exists.
        this.clearOutage();
        usePresenceStore.getState().setConnection('offline');
        void updateTooOldClient().catch((err: unknown) =>
          console.error('ws update:', (err as Error).message),
        );
        this.scheduleReconnect(TOO_OLD_RETRY_MS);
        return;
      }
      usePresenceStore.getState().setConnection('reconnecting');
      this.armOutage();
      // Host presence is no longer observable while the WS is down; drop
      // back to `unknown` so the daemon-offline banner does not linger on top
      // of the WS-reconnecting banner (the two states are distinct).
      usePresenceStore.getState().setHost('unknown');
      // The server said it is going away: dial at once rather than waiting out
      // a backoff, and show 'Restarting' live (not after the outage grace).
      if (ev?.code === CLOSE_SERVER_RESTARTING) {
        usePresenceStore
          .getState()
          .setRestarting({ version: restartingVersion(ev.reason), at: Date.now() });
        this.restartingUntil = Date.now() + RESTART_WINDOW_MS;
        try {
          this.openOnce();
        } catch (err) {
          console.error('ws reopen:', (err as Error).message);
        }
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = (): void => {
      devLog('link', 'socket error', undefined, 'warn');
      // 'close' will follow.
    };
  }

  /**
   * Dial immediately, abandoning the backoff wait (spec/12 § Connection
   * diagnostics screen — Retry now). Backoff resets to its first step so a
   * subsequent failure doesn't resume at the 30s ceiling.
   */
  reconnectNow(): void {
    if (this.closed) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.backoff = INITIAL_BACKOFF_MS;
    this.stopHeartbeat();
    const existing = this.ws;
    this.ws = null;
    try {
      existing?.close();
    } catch {
      // best-effort: closing an already-dead socket may throw; ignore.
    }
    try {
      this.openOnce();
    } catch (err) {
      // NO FALLBACK: a retry that cannot even open (no credential) says so.
      console.error('ws reopen:', (err as Error).message);
    }
  }

  /**
   * The server refused this surface. TERMINAL: stop dialling, drop the dead
   * credential, and say what happened so the app can put the user back at
   * pairing with a reason rather than an unexplained sign-in screen.
   *
   * The credential goes because it can never work again — keeping it would
   * send the app straight back to the same refusal on the next launch, which
   * is the loop this exists to break. An EXPIRED session is a different thing
   * and is deliberately not routed here (spec/10 § Surface).
   */
  private endUnauthenticated(reason: string, opts: { clear?: boolean } = {}): void {
    this.closed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.clearOutage();
    try {
      this.ws?.close();
    } catch {
      // already gone
    }
    this.ws = null;
    // A link being checked can be the cause: the server retires this phone's
    // old surface the moment the new credential says hello. The link check
    // decides — an adopted link makes this refusal moot, a failed one lets it
    // stand (src/lib/credentialLink.ts).
    if (holdRefusalWhileCheckingLink(() => this.sayUnauthenticated(reason, opts))) return;
    this.sayUnauthenticated(reason, opts);
  }

  /**
   * The server said this credential has expired. Renew it with the device key
   * (src/lib/renewCredential.ts) and dial again with the new one: the pairing
   * stays. A server that will not renew it signs the phone out; one that cannot
   * be reached is asked again on the usual backoff.
   */
  private renewAndRedial(): void {
    usePresenceStore.getState().setConnection('reconnecting');
    usePresenceStore.getState().setHost('unknown');
    this.armOutage();
    if (this.renewing) return;
    this.renewing = true;
    void renewCredential()
      .then((outcome) => {
        if (this.closed) return;
        if (outcome.kind === 'renewed') {
          this.reconnectNow();
          return;
        }
        if (outcome.kind === 'refused') {
          console.warn('[ws] credential renewal refused:', outcome.reason);
          this.endUnauthenticated(SESSION_EXPIRED);
          return;
        }
        console.warn('[ws] credential renewal failed, trying again:', outcome.reason);
        this.scheduleReconnect();
      })
      .finally(() => {
        this.renewing = false;
      });
  }

  /** Drop the refused credential and say so; the app goes back to pairing. */
  private sayUnauthenticated(reason: string, opts: { clear?: boolean }): void {
    // A REFUSED credential is dropped — keeping it would send the app straight
    // back into the same refusal next launch. A device that never had one has
    // nothing to drop, and saying "signed out" would be a lie.
    const clear = opts.clear !== false;
    if (clear) clearCredential();
    usePresenceStore.getState().setAuthRejected(reason);
    usePresenceStore.getState().setConnection('unauthenticated');
    usePresenceStore.getState().setHost('unknown');
    // A sign-out is said once, on the pairing screen it lands on (app/pair.tsx).
    if (!clear)
      useUiStore.getState().pushError(errorCopy.title('notConnected'), { detail: reason });
  }

  /**
   * Start the disconnect grace, if the app is on screen and it is not already
   * running or spent. When it expires with the link still down, the outage is
   * real and the banner shows. Backgrounded, nothing is armed: the resume
   * handler arms it afresh when the app comes back.
   */
  private armOutage(): void {
    if (this.closed || this.currentAppState !== 'active') return;
    if (this.outageTimer !== null || usePresenceStore.getState().outageVisible) return;
    this.outageTimer = setTimeout(() => {
      this.outageTimer = null;
      if (this.closed || this.currentAppState !== 'active') return;
      if (usePresenceStore.getState().connection === 'connected') return;
      usePresenceStore.getState().setOutageVisible(true);
      this.lostTimer = setTimeout(() => {
        this.lostTimer = null;
        if (this.closed || this.currentAppState !== 'active') return;
        if (usePresenceStore.getState().connection === 'connected') return;
        usePresenceStore.getState().setServerLost(true);
      }, SERVER_LOST_MS - DISCONNECT_GRACE_MS);
    }, DISCONNECT_GRACE_MS);
  }

  /** The link is back (or no longer being watched): cancel the grace, drop the banner. */
  private clearOutage(): void {
    if (this.outageTimer !== null) {
      clearTimeout(this.outageTimer);
      this.outageTimer = null;
    }
    if (this.lostTimer !== null) {
      clearTimeout(this.lostTimer);
      this.lostTimer = null;
    }
    usePresenceStore.getState().setOutageVisible(false);
    usePresenceStore.getState().setServerLost(false);
  }

  private scheduleReconnect(fixedDelay?: number): void {
    if (this.closed) return;
    let delay = this.backoff;
    if (fixedDelay !== undefined) {
      delay = fixedDelay;
    } else if (this.restartingUntil > Date.now()) {
      delay = RESTART_RETRY_MS;
    } else {
      this.restartingUntil = 0;
      // The restart took longer than announced: it is an outage now, not a restart.
      usePresenceStore.getState().setRestarting(null);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      try {
        this.openOnce();
      } catch (err) {
        console.error('ws reopen:', (err as Error).message);
      }
    }, delay);
  }

  private dispatch(event: WireEvent): void {
    // A refused ask (unknown chat, host error) will never be followed by a last
    // chunk, so the loading state ends here rather than sitting there forever.
    if (event.type === 'chat.error' && typeof event.chatId === 'string') {
      useChatStore.getState().setReplaying(event.chatId, false);
      if (event.seq === undefined) this.history.abandon(event.chatId);
      if (event.chatId === 'pending-spawn') useTasksStore.getState().serverRefused();
    }
    if (event.type === 'auth.ok') {
      // A greeting that got this far is from a current server.
      useUiStore.getState().endCondition(SERVER_TOO_OLD);
      this.positionSnapshotDue = true;
      this.backoff = INITIAL_BACKOFF_MS;
      this.restartingUntil = 0;
      signalLinkBack();
      usePresenceStore.getState().setIdentity(event.accountId, event.surfaceId);
      // The greeting carries EVERY registered host with its presence and the
      // server's cached reports, so the phone's Hosts list is complete from the
      // first frame — asleep hosts included.
      usePresenceStore.getState().setHosts(event.hosts);
      // spec/14 § Composer — push every draft the server never confirmed
      // (typed while offline, or a save that failed mid-flight) now that the
      // link is back.
      useComposerDraftStore.getState().resendPendingOnReconnect();
      // A RE-connect missed whatever the server fanned out while the socket
      // was down: the feed covers chats we hold a transcript for, so new,
      // renamed, deleted and re-ordered chats need the roster again. The
      // first greeting is covered by bootstrap's cold-start fetch.
      if (this.greeted) void refreshRoster();
      // Patch Voice is sent no `settings.changed` (it carries the whole account's
      // settings), so after a reconnect it reads the ones a call needs again.
      if (this.greeted && isVoiceApp()) void useSettingsStore.getState().load();
      this.greeted = true;
      // A credential not bound to this phone's key (its account's first device,
      // a credential link) binds it now, so it renews when it runs out.
      ensureDeviceKey(event.protocol).catch((err: unknown) =>
        console.error('[ws] could not register this phone’s device key:', (err as Error).message),
      );
      this.resumeFeed();
      // spec/12 § "Survives a server restart" — the server's surface→host
      // buffer is gone across a restart, so redeliver every still-pending input
      // now that the link is back (same localId; the host dedups). Same for
      // permission/question responses — see permissionDeliveryTracker.ts.
      outbox.reconnected();
      permissionDeliveryTracker.onReconnect();
      callCommands.onReconnect();
      if (this.currentAppState === 'active') this.startHeartbeat();
      // spec/05 § Speech engines — what this phone can run for a direct call.
      (this.speechEngines ??= createSpeechEngineReporter({
        read: currentSpeechEngines,
        send: (e) => this.safeSend(e),
        onHostsChange: (cb) =>
          usePresenceStore.subscribe((st, prev) => {
            if (st.hosts !== prev.hosts) cb();
          }),
        onError: (err) => console.warn('[patch] could not read this phone’s speech engines', err),
      })).report();
      return;
    }
    const verdict = verdictOfFrame(event);
    if (verdict?.kind === 'refused') {
      // The server is telling us the credential is dead, ahead of the close.
      // Same outcome, said sooner.
      this.endUnauthenticated(verdict.reason);
      return;
    }
    if (verdict?.kind === 'expired' || verdict?.kind === 'server too old') {
      // The credential aged out. The close that follows renews it, or says the
      // server is too old to; nothing to say yet.
      this.frameVerdict = verdict;
      return;
    }
    if (event.type === 'host.online') {
      usePresenceStore.getState().setHostOnline(event.hostId, true);
      // A terminal shell outlives a host restart: ask for each again by id.
      useTerminalStore.getState().hostBack(event.hostId);
      // The host is back — redeliver pending inputs so queued-while-offline
      // turns land promptly and any lost to a flush-time flap heals (idempotent;
      // the host dedups). spec/12.
      outbox.reconnected();
      permissionDeliveryTracker.onReconnect();
      callCommands.onReconnect();
      return;
    }
    if (event.type === 'host.offline') {
      usePresenceStore.getState().setHostOnline(event.hostId, false, event.reason);
      // Terminals are told nothing while the host is away: a PTY session's shell
      // outlives a restart (spec/02 § PTY sessions — Surviving a host restart).
      // The server reports them lost if the host does not return in time.
      return;
    }
    if (event.type === 'host.host') {
      usePresenceStore.getState().setHostReport(event);
      return;
    }
    if (event.type === 'host.unauthenticated') {
      // ONE backend's credential on ONE host is missing/expired (spec/10
      // § Backend credentials). NOT a presence fact: the host emitted this over
      // its own live link, so it stays online — a host that is up and simply
      // logged out of a backend must not be rendered as down.
      usePresenceStore.getState().setHostAccount({
        type: 'host.account',
        hostId: event.hostId,
        backendId: event.backendId,
        connected: false,
        accountEmail: null,
      });
      useUiStore.getState().pushError(errorCopy.title('notSignedIn'), { detail: event.reason });
      return;
    }
    if (event.type === 'host.account') {
      // spec/10 § Surface in Settings — a backend's credential on a NAMED host
      // is switchable from ANY surface, so the phone tracks the same live state
      // the desktop does. Stored against the (host, backend) pair it names:
      // flattening it into an account-wide slot let one logged-out host make
      // every host look logged out.
      usePresenceStore.getState().setHostAccount(event);
      return;
    }
    if (event.type === 'folders.list' || event.type === 'folders.updated') {
      // spec/04 § Folders: each host publishes ITS OWN registry; keep that
      // host's picker group in sync. Both events carry that host's complete
      // roots + recents — replace that host's entry, leave the others alone.
      useFolderStore.getState().setHostFolders({
        hostId: event.hostId,
        roots: event.roots,
        recent: event.recent,
      });
      return;
    }
    if (event.type === 'host.removed') {
      // The host was removed from the account (by any surface): drop it and
      // its cached reports. A surface that missed this learns it from the next
      // `auth.ok`, whose roster no longer names the host.
      usePresenceStore.getState().removeHost(event.hostId);
      return;
    }
    if (event.type === 'memories.changed') {
      useMemoriesStore.getState().changed();
      return;
    }
    // spec/16 § Timers and alarms — every live timer, in the greeting and after each change.
    if (event.type === 'timers.changed') {
      useTimersStore.getState().apply(event.timers);
      void dismissStoppedTimerNotifications(event.timers).catch((e: Error) =>
        console.error('timer notification:', e.message),
      );
      return;
    }
    // spec/16 § Glance cards — every card, in the greeting and after each change.
    if (event.type === 'cards.changed') {
      useCardsStore.getState().apply(event.cards);
      return;
    }
    // spec/09 § bell — the agent-notification log changed; refetch.
    if (event.type === 'notifications.changed') {
      void useNotificationsStore.getState().load();
      return;
    }
    // spec/03 § Settings — the shared settings, in the greeting and after every change.
    if (event.type === 'settings.changed') {
      const state = {
        version: event.version,
        settings: event.settings,
        secrets: event.secrets,
        hosts: event.hosts,
      };
      useSettingsStore.getState().applyShared(state);
      applyDeveloperLogging(event.settings.developerLogging === true);
      return;
    }
    // spec/10 § Surface linking — a new device is asking to sign in.
    if (event.type === 'signin.requested') {
      useSignInStore
        .getState()
        .add({ id: event.id, label: event.label, expiresAt: event.expiresAt });
      return;
    }
    if (event.type === 'signin.resolved') {
      useSignInStore.getState().remove(event.id);
      return;
    }
    // spec/05 § Handover — where the user last was, on whichever surface.
    if (event.type === 'view_position.updated') {
      const { type: _type, ...pos } = event;
      const snapshot = this.positionSnapshotDue;
      this.positionSnapshotDue = false;
      useViewPositionStore.getState().applyUpdated(pos, snapshot);
      return;
    }
    // spec/14 § Composer — server-owned drafts. The cold-start snapshot, sent
    // once right after auth.ok, and the live per-chat updates that follow.
    if (event.type === 'composer_draft.list') {
      useComposerDraftStore.getState().applyDraftList(event.drafts);
      return;
    }
    if (event.type === 'composer_draft.attachments_list') {
      useComposerAttachmentStore.getState().applyList(
        event.drafts.map((d) => ({ draftKey: d.chatId, attachments: d.attachments })),
        'chat',
      );
      return;
    }
    if (event.type === 'composer_draft.updated') {
      useComposerDraftStore.getState().applyDraftUpdated(event.chatId, event.text, event.updatedAt);
      return;
    }
    if (event.type === 'composer_draft.cleared') {
      useComposerDraftStore.getState().applyDraftCleared(event.chatId, event.updatedAt);
      return;
    }
    // Step 3 of 3 (spec/14 & spec/15 § Composer → Attachments).
    if (event.type === 'composer_draft.attachments_changed') {
      useComposerAttachmentStore
        .getState()
        .applyAttachmentsChanged(event.chatId, event.attachments);
      return;
    }
    // spec/14 § New chat drafts — server-owned drafts. The cold-start
    // snapshot, sent once right after auth.ok, and the live updates that
    // follow.
    // spec/04 § Tasks — the account's areas and tasks, whole, on connect and after every change.
    if (event.type === 'tasks.state') {
      useTasksStore.getState().applyState(event);
      return;
    }
    if (event.type === 'new_chat_draft.list') {
      useNewChatDraftStore.getState().applyDraftList(event.drafts);
      return;
    }
    if (event.type === 'new_chat_draft.attachments_list') {
      useComposerAttachmentStore.getState().applyList(
        event.drafts.map((d) => ({ draftKey: d.id, attachments: d.attachments })),
        'new-chat-draft',
      );
      return;
    }
    if (event.type === 'new_chat_draft.updated') {
      useNewChatDraftStore.getState().applyDraftUpdated({
        ...event.draft,
        updatedAt: event.updatedAt,
      });
      return;
    }
    if (event.type === 'new_chat_draft.removed') {
      useNewChatDraftStore.getState().applyDraftCleared(event.id, event.updatedAt);
      return;
    }
    if (event.type === 'new_chat_draft.attachments_changed') {
      useComposerAttachmentStore.getState().applyAttachmentsChanged(event.id, event.attachments);
      return;
    }
    if (
      event.type === 'patch.terminal.ready' ||
      event.type === 'patch.terminal.output' ||
      event.type === 'patch.terminal.exit' ||
      event.type === 'patch.terminal.error'
    ) {
      // spec/15 § Host files and terminal. Straight to the terminal's own
      // store, unbatched: a keystroke's echo is the one thing on this link a
      // person is watching for character by character.
      useTerminalStore.getState().ingest(event);
      return;
    }
    if (event.type === 'patch.browser_view.frame') {
      // spec/15 § Browser hand-off. Live-only, never a timeline entry.
      useBrowserHandoffStore.getState().applyFrame(event.chatId, event);
      return;
    }
    if (event.type === 'patch.browser_view.status') {
      useBrowserHandoffStore.getState().applyStatus(event);
      return;
    }
    if (event.type === 'patch.browser_handoff.state') {
      useBrowserHandoffStore.getState().applyState(event);
      return;
    }
    if (event.type === 'patch.browser_view.form') {
      useBrowserHandoffStore.getState().applyForm(event);
      return;
    }
    // Experimental: a chat asked this phone to do something (patch_phone).
    if (event.type === 'phone.control') {
      handlePhoneControl(event.command);
      return;
    }
    // spec/07 § A call is a record: every call as its host last said, and each change
    // as it happens. This phone's own call is the one it holds the line of.
    if (event.type === 'call.set' || event.type === 'call.record') {
      if (callSurface.apply(event).lostCall) void playCallSound('ended');
      return;
    }
    if (event.type === 'call.ack') {
      callCommands.acked(event.requestId);
      return;
    }
    // spec/09 § Reaching the user — under `auto-notify` a call is spoken aloud
    // rather than ringing. Nothing is accepted and nothing is answered.
    if (event.type === 'device.log_request') {
      void answerDeviceLogRequest(event.requestId, event.sinceMs).catch((e: Error) =>
        console.error('device log:', e.message),
      );
      return;
    }
    if (event.type === 'chat.speak') {
      speakInterrupt(event.callId, event.chatId, event.message);
      return;
    }
    // spec/12 § Guaranteed input delivery — retire the pending mark on any event
    // that confirms an outgoing input was received (ack / queued / running /
    // reply / error). Runs for chat.input_ack too, which applyEvent ignores.
    observeDelivery(event);
    // Delivered, whatever the outcome — including a request the host
    // itself denied as expired. See permissionDeliveryTracker.ts.
    if (event.type === 'chat.permission_response') {
      permissionDeliveryTracker.ack(event.requestId);
    }
    // A history page is one frame carrying many entries (spec/03 § Chat
    // history). Unpack into the same queue the live path uses — same events,
    // same order, same reducer — and commit at once: there is nothing still to
    // come that it could coalesce with, and the transcript should paint once.
    if (event.type === 'chat.history') {
      const { chatId, requestId, entries } = event;
      const store = useChatStore.getState();
      // The reader asked for older entries: the window widens to hold them.
      const held = this.history.span(chatId);
      if (held) {
        const older = entries.filter(
          (e) => ((e as { seq?: number }).seq ?? held.first) < held.first,
        );
        growChatWindow(chatId, older.length);
      }
      const followUp = this.history.answered(event);
      // A followed chat nobody has open goes to the offline copy; one on
      // screen, already in the store, or asked for by this surface goes to the store as well.
      const shown =
        (requestId !== FEED_LAST_SCREEN_REQUEST_ID && requestId !== FEED_CATCH_UP_REQUEST_ID) ||
        store.activeChatId === chatId ||
        (store.timelines[chatId]?.length ?? 0) > 0;
      if (shown) {
        for (const inner of entries) this.dispatch(inner as WireEvent);
      } else {
        this.cacheOnly(entries as WireEvent[]);
      }
      for (const inner of event.pending) this.dispatch(inner as WireEvent);
      for (const inner of event.queued) this.dispatch(inner as WireEvent);
      this.flushStoreQueue();
      store.setReplaying(chatId, false);
      if (event.turnEnds?.length) store.noteHistoryTurnEnds(chatId, event.turnEnds);
      if (shown) this.askHistory(followUp);
      else if (followUp) this.history.abandon(chatId);
      return;
    }
    // Chats moved between sections: the roster refresh bumps `rosterGeneration`, which
    // every open lifecycle screen refetches on.
    if (event.type === 'chats.moved') {
      void refreshRoster();
      return;
    }
    if (event.type === 'feed.reset') {
      saveFeedPos(event.feedPos);
      void refreshRoster();
      return;
    }
    if (
      (event.type === 'chat.state' || event.type === 'chat.spawned') &&
      event.feedPos !== undefined
    ) {
      noteFeedPos(event.feedPos);
    }
    this.queueForStore(event);
  }

  /**
   * Hold a store event for up to one frame so a burst commits once.
   *
   * A history page delivers many entries at once — measured at 582
   * events in 444ms on a busy chat — and a commit per event meant a re-render
   * and a full-timeline regroup per event. Coalescing is what keeps opening a
   * long chat from locking the JS thread. Ordering is preserved: events are
   * committed in arrival order, and the store applies a batch as a single
   * sequential fold, so the result is identical to applying them one by one.
   */
  private queueForStore(event: WireEvent): void {
    this.storeQueue.push(event);
    if (this.storeFlushTimer !== null) return;
    this.storeFlushTimer = setTimeout(() => {
      this.storeFlushTimer = null;
      this.flushStoreQueue();
    }, STORE_BATCH_MS);
  }

  private cacheOnly(events: WireEvent[]): void {
    const byChat = new Map<string, unknown[]>();
    for (const e of events) {
      const chatId = (e as { chatId?: unknown }).chatId;
      if (typeof chatId !== 'string') continue;
      const list = byChat.get(chatId);
      if (list) list.push(e);
      else byChat.set(chatId, [e]);
    }
    for (const [chatId, list] of byChat) {
      saveEvents(chatId, list, this.history.span(chatId));
      useChatStore.getState().noteTranscriptHead(chatId, list);
    }
    for (const e of events) {
      if (e.type !== 'chat.permission_response' || e.chatId === undefined) continue;
      saveResolution(
        e.chatId,
        e.requestId,
        e.decision === 'deny' || e.approve === false ? 'deny' : 'approve',
        e.answers,
      );
    }
  }

  /** Commit everything gathered so far. Safe to call with an empty queue. */
  private flushStoreQueue(): void {
    if (this.storeQueue.length === 0) return;
    const batch = this.storeQueue;
    this.storeQueue = [];
    const began = Date.now();
    const cuts = useChatStore.getState().applyEvents(batch);
    // A stall report names what ran last: say so when a commit was the slow part.
    const took = Date.now() - began;
    if (took >= 100)
      noteCrumb(
        `store commit ${batch.length} events ${took}ms (fold ${lastCommitTiming.foldMs} set ${lastCommitTiming.setMs})`,
      );
    // Keep what was just drawn, so reopening this chat — or coming back after
    // Android has killed the app — paints from the phone instead of asking
    // the host for all of it again (spec/15 § Instant open). Only the durable
    // events are kept, and the write is coalesced; see transcriptCache.
    const byChat = new Map<string, unknown[]>();
    for (const event of batch) {
      const chatId = (event as { chatId?: unknown }).chatId;
      if (typeof chatId !== 'string') continue;
      if (isDurable(event)) this.history.live(chatId, event.seq);
      const list = byChat.get(chatId);
      if (list) list.push(event);
      else byChat.set(chatId, [event]);
    }
    this.noteCuts(cuts);
    for (const [chatId, events] of byChat) saveEvents(chatId, events, this.history.span(chatId));
    // An answer carries no seq, so `saveEvents` skips it; the store's own
    // tap-to-answer path records its answers, this covers the host's echo of
    // one given elsewhere (spoken, or from another surface).
    for (const event of batch) {
      if (event.type !== 'chat.permission_response' || event.chatId === undefined) continue;
      saveResolution(
        event.chatId,
        event.requestId,
        event.decision === 'deny' || event.approve === false ? 'deny' : 'approve',
        event.answers,
      );
    }
  }
}

let _singleton: PatchWs | null = null;
export function getWs(): PatchWs {
  if (!_singleton) _singleton = PatchWs.default();
  return _singleton;
}
export function resetWs(): void {
  _singleton?.close();
  _singleton = null;
}

/** How long store changes are gathered before checking whether the followed set changed. */
const FOLLOW_SYNC_MS = 300;
const FEED_POS_KEY = 'patch.feedPos';

function loadFeedPos(): number | null {
  const raw = feedStore().getString(FEED_POS_KEY);
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function saveFeedPos(pos: number): void {
  feedStore().set(FEED_POS_KEY, String(pos));
}

function noteFeedPos(pos: number): void {
  const held = loadFeedPos();
  if (held === null || pos > held) saveFeedPos(pos);
}
