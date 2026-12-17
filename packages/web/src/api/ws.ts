// Browser WebSocket client. Connects to /ws on the same origin; handshake
// sends `hello` with stored bearer; reconnects with capped exponential
// backoff and reads each chat's history from the server (`chat.history_request`,
// the account feed); a host is never asked for history.
//
// Surfaces:
//   - dispatches into chatStore / presenceStore / voiceStore
//   - exposes `send(event)` for outbound (chat.input, chat.permission_response,
//     chat.archive_request, chat.pin_request, call.command, etc.)

import { announceChatsMoved } from '../lib/chatsMoved.js';
import { deviceIdentity } from '../lib/deviceIdentity.js';
import { reloadForCurrentBundle, __resetReloadGuardForTests } from '../lib/clientTooOld.js';
import {
  HistoryLedger,
  isDurable,
  type HistoryRequest,
  CLOSE_CLIENT_TOO_OLD,
  CLOSE_SERVER_RESTARTING,
  RESTART_RETRY_MS,
  RESTART_WINDOW_MS,
  decodeCompat,
  encode,
  errorCopy,
  providerDescriptor,
  providerForBackendId,
  restartingVersion,
  type WireEvent,
  WIRE_PROTOCOL_VERSION,
  cannotRenewDetail,
  RENEWAL_PROTOCOL,
  SESSION_EXPIRED,
  verdictOfClose,
  verdictOfFrame,
  signalLinkBack,
  type CredentialVerdict,
} from '@patch/wire';
import { ensureDeviceKey, renewSession } from '../lib/renewCredential.js';
import { loadCredential } from '../lib/credential.js';
import { focusedChatId, visibleChatIds } from '../model/select.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { saveEvents } from '../lib/transcriptCache.js';
import { useServerMoveStore } from '../stores/serverMoveStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { speakInterrupt } from '../lib/speakInterrupt.js';
import { useUiStore } from '../stores/uiStore.js';
import { useMeetingStore } from '../stores/meetingStore.js';
import { useSpeechSetupStore } from '../stores/speechSetupStore.js';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';
import { useTerminalStore } from '../stores/terminalStore.js';
import { useHostSearchStore } from '../stores/hostSearchStore.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';
import { useDraftStore } from '../stores/draftStore.js';
import { useSignInStore } from '../stores/signInStore.js';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { takeSignInConfirm } from '../lib/signInConfirm.js';
import { observeDelivery, outbox, sendMessage } from '../lib/outbox.js';
import { lateAnswerMessage } from '../lib/lateAnswer.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { callCommands } from '../lib/callCommands.js';
import { callSurface } from '../lib/callSurface.js';
import { playCallSound } from '../lib/callSound.js';
import { showServerNotify } from '../lib/serverNotify.js';
import { onServerVersion, runningBundle } from '../lib/liveUpdate.js';
import { getAutoUpdateHosts } from '../lib/autoUpdatePref.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';
import { useTasksStore } from '../stores/tasksStore.js';

/**
 * Say ONCE, per distinct thing, that we ignored something from a newer sender
 * (spec/03 § Forward compatibility). `chat.state` arrives constantly, so a line
 * per frame would bury the console; the durable record is `wireCompatStats()`,
 * which the diagnostics screen reports.
 */
const compatSeen = new Set<string>();
function noteFirstSight(what: string): void {
  if (compatSeen.has(what)) return;
  compatSeen.add(what);
  console.warn(`[patch] wire: ignoring unknown ${what} — this surface is behind the host`);
}

/**
 * A frame `decodeCompat` could not tolerate at all (not "newer sender, unknown
 * field/type" — a genuine shape mismatch: bad enum, wrong type, invalid JSON).
 * That is stronger evidence of stale-bundle skew than anything `onServerVersion`
 * can see, because it fires on a live connection with no reconnect in between —
 * exactly the case `onServerVersion` (the `auth.ok` bundle-hash check) cannot
 * catch, since nothing forced this socket to reconnect and re-announce a
 * version.
 *
 * Previously this dropped the one frame and showed a dismissible toast: the
 * chat kept rendering, missing whatever that frame was, with no visible sign
 * anything was wrong beyond a banner easy to miss mid-conversation — a surface
 * silently missing content it has no way to know it's missing, which is
 * exactly what NO FALLBACK (CLAUDE.md) exists to rule out. Reload is not a
 * shot in the dark either: the surface most likely to hit this is running the
 * exact stale bundle `onServerVersion` exists to replace, so reusing that
 * reload path (not a bespoke error screen) fixes the actual cause, not just
 * the symptom.
 *
 * Guarded so a burst of bad frames before navigation actually completes can't
 * call `reload()` more than once. `deps.reload` is a test seam (default
 * `window.location.reload()`), same shape as `onServerVersion`.
 */
let reloadingOnWireMismatch = false;
/** Banner already staged for a wire mismatch (the auto-update-off path). */
let wireMismatchBannerStaged = false;
function reloadOnWireMismatch(detail: string, deps: { reload?: () => void } = {}): void {
  if (reloadingOnWireMismatch) return;
  // "Update automatically" off: nothing reloads without the user pressing the
  // banner's button. Say what was seen and stage the banner instead.
  if (!getAutoUpdateHosts()) {
    // Once per staged banner: a stale bundle hits this on every undecodable
    // frame. Re-stage only if the store was cleared since.
    if (wireMismatchBannerStaged && useWebUpdateStore.getState().staleSince !== null) return;
    wireMismatchBannerStaged = true;
    console.error(`[patch] wire: ${detail} — update automatically is off, waiting for Reload`);
    useWebUpdateStore.getState().setAvailable('wire-mismatch');
    return;
  }
  reloadingOnWireMismatch = true;
  console.error(`[patch] wire: ${detail} — reloading to pick up the current bundle`);
  // A reload that already happened and did not fix it is not repeated.
  if (reloadForCurrentBundle(Date.now(), sessionStorage, deps.reload) === 'loop-guard') {
    console.error(`[patch] wire: ${detail} — a reload did not fix it`);
    useWebUpdateStore.getState().setAvailable('wire-mismatch');
  }
}

/** The bundle the server said it serves on the last `auth.ok`. */
let serverBundle: string | null = null;
/** Unreadable frame types already said on this page, so each is said once. */
const unreadableSaid = new Set<string>();

/**
 * A frame this page cannot read at all. Who is behind decides what helps
 * (spec/03 § Compatibility contract):
 *
 *   * this page is not the bundle the server serves → it is the stale side, and
 *     reloading fixes it (`reloadOnWireMismatch`);
 *   * this page IS the server's current bundle → a reload loads the same code
 *     and changes nothing. The frame came from a host on another version (or
 *     is a bug). Said once per event type, as an error, and counted in
 *     `wireCompatStats().unreadable` for the diagnostics screen — never a
 *     reload loop and never a banner per frame.
 */
function onUnreadableFrame(err: Error, data: string, deps: { reload?: () => void } = {}): void {
  const running = runningBundle();
  if (serverBundle === null || running === null || running !== serverBundle) {
    reloadOnWireMismatch(`malformed wire event: ${err.message}`, deps);
    return;
  }
  let type = '<invalid JSON>';
  try {
    const t = (JSON.parse(data) as { type?: unknown }).type;
    type = typeof t === 'string' ? t.slice(0, 64) : '<no type>';
  } catch {
    // stays <invalid JSON>
  }
  console.error(`[patch] wire: a ${type} frame could not be read: ${err.message}`);
  if (unreadableSaid.has(type)) return;
  unreadableSaid.add(type);
  useUiStore.getState().pushError(errorCopy.title('versionMismatch'), {
    detail: `A ${type} message could not be read: ${err.message}. This app is current with the server, so the host that sent it is probably on a different version; it updates on its own.`,
  });
}

/** Test seam: clear reload-guard state between cases. */
export function __resetWireMismatchReloadForTests(): void {
  reloadingOnWireMismatch = false;
  wireMismatchBannerStaged = false;
  serverBundle = null;
  unreadableSaid.clear();
  __resetReloadGuardForTests();
}
import { BUILD_INFO } from '../lib/buildInfo.js';
import { startSpeechEngineReports, type SpeechEngineReporter } from '../lib/direct/engineReport.js';
import {
  INPUT_REPORT_INTERVAL_MS,
  listenForPageInput,
  onIdleDetectionChange,
  readInputReport,
  startIdleDetection,
} from '../lib/inputPresence.js';
import { statusOf } from '../stores/types.js';
import { serverWsUrl } from '../lib/serverOrigin.js';
import { setCallDetail } from '../lib/callLog.js';
import { answerDeviceLogRequest } from '../lib/deviceLog.js';

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
/** spec/05 line 71: surface emits surface.heartbeat every 10s while foregrounded. */
export const HEARTBEAT_INTERVAL_MS = 10_000;

/**
 * How often the open chat is re-synced from its cursor while its turn is
 * running. The server records every event, but a live detail event that never
 * reaches this surface (a dropped subscription, a lost frame) is otherwise
 * never noticed: the pane freezes mid-turn with the spinner up. The history
 * read back-fills the gap and re-subscribes the socket to the chat.
 */
export const RUNNING_RESYNC_MS = 5_000;
/**
 * Zombie-socket watchdog window (patch/todo.md "Test with slow, unreliable
 * train internet"). On flaky mobile data a socket can go HALF-OPEN — TCP dies
 * silently, the browser never fires `close`, `readyState` stays OPEN — so the
 * surface would sit "connected" forever while nothing flows. The server pongs
 * every `surface.heartbeat` with a `surface.heartbeat_ack`; once we've seen one
 * ack (proving the server supports it) we treat NO inbound traffic for this
 * long as a dead link and force a reconnect. 30s = 3 missed heartbeat cycles,
 * matching the server's own stale-surface window (spec/01).
 */
export const HEARTBEAT_LIVENESS_TIMEOUT_MS = 30_000;
/**
 * How long an inbound store event is held so a burst commits once (~one frame).
 *
 * A history page delivers many entries at once — measured at 582 events
 * in 444ms on a busy chat — and a commit per event meant a re-render of the
 * whole stream per message. That is what made opening a chat fill in visibly,
 * one message at a time, with the scroll chasing the growing content all the
 * way down. Matches `apps/mobile/src/api/ws.ts`.
 */
export const STORE_BATCH_MS = 16;

/** How many chats that came into the list live a surface follows besides those it holds. */
export const FEED_RECENT_CHATS = 30;
/** How long store changes are gathered before the follow set is re-checked. */
export const FOLLOW_SYNC_MS = 300;

export class PatchWs {
  private ws: WebSocket | null = null;
  private backoff = INITIAL_BACKOFF_MS;
  /** Until when redials stay fast after a going-away notice (0 = not restarting). */
  private restartingUntil = 0;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  /** spec/09 § Presence heuristic — `surface.input` reports, hidden or not. */
  private inputTimer: number | null = null;
  private speechEngines: SpeechEngineReporter | null = null;
  private stopAwayReports: (() => void) | null = null;
  private resyncTimer: number | null = null;
  private closed = false;
  private url: string;
  private visibilityHandler: (() => void) | null = null;
  /** Epoch ms of the last inbound frame — the zombie-socket watchdog input. */
  private lastInboundAt = 0;
  /** True once this socket has received a heartbeat ack (arms the watchdog). */
  private pongSupported = false;
  /** What this device holds of each chat's history; outlives the socket. */
  readonly history = new HistoryLedger();
  /**
   * The chats the server was last told this surface follows, on this socket
   * (`feed.resume` / `feed.follow`, spec/03 § Account feed). `null` until the
   * feed is resumed on the current connection.
   */
  private followed: Set<string> | null = null;
  /**
   * Chats that came into the list live on this socket — new, or back from the
   * archive on another device — newest last. Followed while they stay active,
   * though this surface holds nothing of them yet: they are the chats arriving
   * at the top of its list (spec/03 § Account feed).
   */
  private readonly arrived = new Set<string>();
  /** Coalesces store changes into one `feed.follow` check. */
  private followTimer: number | null = null;
  private storeUnsub: (() => void) | null = null;
  /** Store events gathered so far in the current batch window, in arrival order. */
  private storeQueue: WireEvent[] = [];
  private storeFlushTimer: number | null = null;
  /** What `auth.expired` said on this socket: its close is read by it, whatever reason the close carries. */
  private frameVerdict: CredentialVerdict | null = null;

  constructor(url: string) {
    this.url = url;
  }

  connect(): void {
    this.closed = false;
    this.openOnce();
    this.attachVisibility();
    // Opening or leaving a chat, and the list changing (a chat new, unarchived
    // or moved to the top elsewhere), change what this surface follows; the
    // server hears about it with `feed.follow`.
    this.storeUnsub?.();
    const unsubChats = useChatStore.subscribe((now, prev) => {
      if (now.chats !== prev.chats) this.scheduleFollowSync();
    });
    const unsubLayout = useLayoutStore.subscribe((now, prev) => {
      if (now.root !== prev.root || now.focusedGroupId !== prev.focusedGroupId)
        this.scheduleFollowSync();
    });
    this.storeUnsub = () => {
      unsubChats();
      unsubLayout();
    };
  }

  close(): void {
    this.closed = true;
    // Whatever this link found wrong with its server is no longer this app's to report.
    useUiStore.getState().endCondition('serverTooOld');
    this.storeUnsub?.();
    this.storeUnsub = null;
    if (this.followTimer !== null) {
      window.clearTimeout(this.followTimer);
      this.followTimer = null;
    }
    this.followed = null;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.stopInputReports();
    this.stopRunningResync();
    this.detachVisibility();
    // Commit anything still inside the batch window. Dropping it would lose
    // real, already-received transcript — the queue is not a cache.
    if (this.storeFlushTimer !== null) {
      window.clearTimeout(this.storeFlushTimer);
      this.storeFlushTimer = null;
    }
    this.flushStoreQueue();
    this.ws?.close();
    this.ws = null;
    usePresenceStore.getState().setConnection('offline');
    // App teardown — drop the delivery timers so nothing leaks. (The outbox
    // keeps its turns: they outlive the socket.)
    permissionDeliveryTracker.reset();
    callCommands.reset();
  }

  private attachVisibility(): void {
    /* v8 ignore next -- jsdom (the test environment) always defines `document`; this SSR/non-DOM guard cannot be exercised under vitest+jsdom. */
    if (typeof document === 'undefined') return;
    const handler = (): void => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (document.hidden) {
        this.safeSend({ type: 'surface.backgrounded' });
        this.stopHeartbeat();
      } else {
        this.safeSend({ type: 'surface.foregrounded' });
        this.startHeartbeat();
      }
    };
    this.visibilityHandler = handler;
    document.addEventListener('visibilitychange', handler);
  }

  private detachVisibility(): void {
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    this.visibilityHandler = null;
  }

  /**
   * Explicit foreground/background control (spec/05 ## Menu-bar surface). The
   * menu-bar tray popover is an Electron `BrowserWindow` whose `.hide()` does
   * NOT fire the renderer's `visibilitychange` (Electron only fires it on
   * occlude/minimize, not on hide), so the document-visibility path alone can't
   * stop the heartbeat when the dropdown closes — heartbeats would leak while
   * only the tray icon is visible. The desktop main process therefore drives
   * these directly from the popover's show/hide. `surface.heartbeat` then fires
   * only while the dropdown is open, exactly as spec/05 requires.
   */
  foreground(): void {
    this.safeSend({ type: 'surface.foregrounded' });
    this.startHeartbeat();
  }

  background(): void {
    this.safeSend({ type: 'surface.backgrounded' });
    this.stopHeartbeat();
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    this.heartbeatTimer = window.setInterval(() => {
      this.safeSend({ type: 'surface.heartbeat' });
      this.checkLiveness();
    }, HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Detect a half-open ("zombie") socket. Only meaningful once we've seen a
   * heartbeat ack (`pongSupported`): from then on the server pongs every 10s,
   * so a gap in ALL inbound traffic wider than the liveness window means the
   * link is dead even though `readyState` still reports OPEN. Force a reconnect.
   */
  private checkLiveness(): void {
    if (!this.pongSupported) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.lastInboundAt > HEARTBEAT_LIVENESS_TIMEOUT_MS) {
      this.onZombie();
    }
  }

  /**
   * Tear down a socket the watchdog has judged dead. Stop the heartbeat and
   * close the socket — the 'close' handler then flips us to 'reconnecting' and
   * schedules the reconnect (which redelivers every still-pending input). We
   * also set 'reconnecting' up front so the amber banner shows immediately,
   * even if the underlying socket is slow to fire its own 'close'. NO FALLBACK
   * that pretends the link is alive.
   */
  /**
   * Public escape hatch for "the socket looks open but nothing is coming back".
   * The heartbeat watchdog only catches a link that has gone silent ENTIRELY;
   * it cannot catch a socket the SERVER has stopped addressing while still
   * pong'ing on it (a routing orphan). The delivery tracker calls this when an
   * input goes unanswered, so the reconnect — which re-registers this surface
   * server-side and redelivers every pending input — is tried BEFORE the user
   * is shown a failure.
   */
  forceReconnect(reason: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    console.warn(`[patch] forcing WS reconnect: ${reason}`);
    this.onZombie();
    return true;
  }

  private onZombie(): void {
    this.stopHeartbeat();
    usePresenceStore.getState().setConnection('reconnecting');
    try {
      this.ws?.close();
    } catch {
      // best-effort: closing an already-dead socket may throw; ignore.
    }
  }

  private startInputReports(): void {
    listenForPageInput();
    if (this.inputTimer !== null) return;
    const report = (): void => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      readInputReport().then(
        (event) => this.safeSend(event),
        (err: unknown) => console.error('[patch] could not read input idle time', err),
      );
    };
    report();
    this.inputTimer = window.setInterval(report, INPUT_REPORT_INTERVAL_MS);
    // `away` changing is reported at once, not at the next tick: a lock or a
    // lid closing is when the phone should take over (spec/09 § Presence heuristic).
    this.stopAwayReports = getDesktopBridge()?.onSystemAwayChange?.(report) ?? null;
    onIdleDetectionChange(report);
    startIdleDetection().catch((err: unknown) =>
      console.error('[patch] could not start idle detection', err),
    );
  }

  private startRunningResync(): void {
    if (this.resyncTimer !== null) return;
    this.resyncTimer = window.setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const { chats } = useChatStore.getState();
      for (const chatId of visibleChatIds(useLayoutStore.getState())) {
        if (statusOf(chats[chatId]) === 'running') this.requestHistory(chatId, { force: true });
      }
    }, RUNNING_RESYNC_MS);
  }

  private stopRunningResync(): void {
    if (this.resyncTimer !== null) {
      window.clearInterval(this.resyncTimer);
      this.resyncTimer = null;
    }
  }

  private stopInputReports(): void {
    if (this.inputTimer !== null) {
      this.stopAwayReports?.();
      this.stopAwayReports = null;
      onIdleDetectionChange(null);
      window.clearInterval(this.inputTimer);
      this.inputTimer = null;
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** Best-effort send: a no-op when the socket is not open. For frames that are re-sent anyway. */
  safeSend(event: WireEvent): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(encode(event));
  }

  send(event: WireEvent): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('PatchWs: not connected');
    }
    this.ws.send(encode(event));
    // The hub reads `chatId: null` as "unsubscribe from everything" bar the followed chats.
    if (event.type === 'chat.focus_change' && event.chatId === null)
      this.history.dropWatch(this.followed ?? new Set());
  }

  private get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private sendHistory(request: HistoryRequest): void {
    this.safeSend({ type: 'chat.history_request', ...request });
  }

  /**
   * Ask for what this device lacks of a chat (spec/03 § Chat history): its last
   * screen when it holds nothing, else what follows the span it holds. The read
   * also subscribes this surface to the chat's live events. `force` asks again
   * though an ask is outstanding. No-op when the socket is not open: the connect
   * handler resumes the feed once the link is up.
   */
  requestHistory(chatId: string, opts?: { force?: boolean }): void {
    if (!this.isOpen) return;
    const request = this.history.forward(chatId, opts);
    if (!request) return;
    // A history answer states what is still pending on the chat; clear first so
    // a request resolved while this client was away stops showing as open.
    useChatStore.getState().clearPendingPermissions(chatId);
    this.sendHistory(request);
    useChatStore.getState().setReplaying(chatId, true);
  }

  /** Forget what is held of a chat, drop its transcript and read it again: its track changed. */
  restartHistory(chatId: string): void {
    this.history.reset(chatId);
    useChatStore.getState().clearTimeline(chatId);
    this.requestHistory(chatId, { force: true });
  }

  /** The page before the span this surface holds, as the reader scrolls up. */
  loadEarlier(chatId: string): void {
    if (!this.isOpen) return;
    const request = this.history.earlier(chatId);
    if (request) this.sendHistory(request);
  }

  /**
   * The chats this surface follows (spec/03 § Account feed, spec/05 § Loading):
   * the chat open, every chat it holds a transcript of, and every chat that
   * came into its list live and is still active. Cheap — it reads no
   * transcript — because it is re-checked as the list changes. The open chat
   * is followed even before the roster lists it (a deep link on a cold start):
   * following is what subscribes this socket to it.
   */
  private followIds(): Set<string> {
    const { chats, timelines } = useChatStore.getState();
    const ids = new Set(visibleChatIds(useLayoutStore.getState()));
    for (const chatId of Object.keys(chats)) {
      if ((timelines[chatId]?.length ?? 0) > 0) ids.add(chatId);
    }
    for (const chatId of this.arrived) {
      if (chats[chatId]?.status === 'active') ids.add(chatId);
    }
    return ids;
  }

  /**
   * A chat entering this surface's list live: one it did not list, or listed
   * as archived, now active. Keeps the newest `FEED_RECENT_CHATS` of them.
   */
  private noteArrival(chatId: string, status: string | undefined): void {
    if (this.followed === null || status !== 'active') return;
    if (useChatStore.getState().chats[chatId]?.status === 'active') return;
    this.arrived.delete(chatId);
    this.arrived.add(chatId);
    if (this.arrived.size > FEED_RECENT_CHATS) {
      this.arrived.delete(this.arrived.values().next().value as string);
    }
  }

  private followList(ids: Iterable<string>): Array<{ chatId: string; after: number }> {
    return [...ids].map((chatId) => ({ chatId, after: this.history.cursor(chatId) }));
  }

  /**
   * After every connect, to a server that runs the feed: the last feed position
   * this device holds and every chat it follows, with the position it holds in
   * each (spec/03 § Account feed). The server sends what changed since and
   * catches each chat up; nothing is asked of a host.
   */
  private resumeFeed(): void {
    const ids = this.followIds();
    const follow = this.followList(ids);
    this.history.noteFollow(ids);
    this.followed = ids;
    const after = loadFeedPos();
    this.send({ type: 'feed.resume', ...(after !== null ? { after } : {}), follow });
  }

  private scheduleFollowSync(): void {
    if (this.followTimer !== null) return;
    this.followTimer = window.setTimeout(() => {
      this.followTimer = null;
      this.syncFollow();
    }, FOLLOW_SYNC_MS);
  }

  /**
   * Tell the server when the set of chats this surface follows has changed — a
   * chat opened, one that appears or comes back (new, or unarchived on another
   * device), one dropped off the list — with `feed.follow`, which replaces the
   * set. Without it the server keeps the set from connect time: a chat that
   * came back since gets no entries live until it is opened.
   */
  syncFollow(): void {
    const followed = this.followed;
    if (followed === null) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const ids = this.followIds();
    if (ids.size === followed.size && [...ids].every((c) => followed.has(c))) return;
    const follow = this.followList(ids);
    this.history.dropWatch(ids);
    this.history.noteFollow([...ids].filter((c) => !followed.has(c)));
    this.followed = ids;
    this.send({ type: 'feed.follow', follow });
  }

  private openOnce(): void {
    const cred = loadCredential();
    usePresenceStore.getState().setConnection('connecting');
    // Fresh socket — the watchdog is disarmed until this connection proves the
    // server pongs (a new server across a reconnect might not support acks).
    this.pongSupported = false;
    this.lastInboundAt = Date.now();
    this.history.socketClosed();
    // Nor has it been told what this surface follows: that waits for the resume.
    // A chat that arrived on the last socket and was caught up is held now.
    this.followed = null;
    this.arrived.clear();

    const ws = new WebSocket(this.url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.backoff = INITIAL_BACKOFF_MS;
      this.restartingUntil = 0;
      this.lastInboundAt = Date.now();
      // hello with bearer (per spec/10 — auth is on the hello frame, not
      // a query param, since browsers can't set custom headers on WS).
      // Report the bundle THIS surface booted from (spec/11 § Version reporting),
      // so the server can tell a surface still running an old bundle from one
      // that's picked up the current deploy.
      const identity = deviceIdentity();
      const shellVersion = getDesktopBridge()?.shellVersion;
      const hello: WireEvent = {
        type: 'hello',
        clientType: 'surface-web',
        clientVersion: BUILD_INFO.version,
        protocol: WIRE_PROTOCOL_VERSION,
        clientGitSha: BUILD_INFO.gitSha,
        clientBuiltAt: BUILD_INFO.builtAt,
        ...(shellVersion ? { clientNativeVersion: shellVersion } : {}),
        ...(cred ? { auth: cred } : {}),
        ...identity,
      };
      ws.send(JSON.stringify(hello));
      usePresenceStore.getState().setConnection('connected');
      // Connection forensics for the diagnostics screen (spec/12 § Connection
      // diagnostics screen): a link that has come up at least once is never
      // treated as "this surface can't connect at all".
      usePresenceStore.getState().noteWsOpen(this.url);

      // Missed events for every chat this surface holds are caught up by the
      // account feed once `auth.ok` arrives (`resumeFeed`); transcripts of
      // chats only known as roster rows load lazily on open (spec/12 § Cold
      // start loads metadata only).

      // spec/12 § "Survives a server restart" — the server's in-memory
      // surface→host buffer is gone across a restart, so any input we sent
      // before the drop was never delivered. The surface is the source of truth
      // until it sees an ack: redeliver every still-pending input now that the
      // link is back (same localId; the host dedups).
      outbox.reconnected();
      // Same reasoning for permission/question responses — see
      // permissionDeliveryTracker.ts.
      permissionDeliveryTracker.onReconnect();
      callCommands.onReconnect();
    });

    ws.addEventListener('message', (msg) => {
      // Any inbound frame proves the socket is alive — feed the zombie watchdog
      // before we even decode (a malformed frame still means the link is up).
      this.lastInboundAt = Date.now();
      // A frame arriving is the network working again: requests it never carried run now.
      signalLinkBack();
      const data = typeof msg.data === 'string' ? msg.data : '';
      let result: ReturnType<typeof decodeCompat>;
      try {
        // `decodeCompat`, not `decode`: this surface can be OLDER than the
        // host that sent the frame — a phone that was off during a deploy, a
        // desktop shell that has not restarted — and an additive field on
        // `chat.state` must not take the sidebar and the chat view down with a
        // wall of banners (spec/03 § Forward compatibility). Everything that is
        // actually malformed still throws: NO FALLBACK applies to frames that
        // are wrong, not to frames that are newer — see `reloadOnWireMismatch`.
        result = decodeCompat(data);
      } catch (err) {
        onUnreadableFrame(err as Error, data);
        return;
      }
      if (!result.ok) {
        // An event type this build has never heard of. There is nothing to do
        // with it, and one banner per frame would bury the app. It is counted
        // in `wireCompatStats()` and reported by the diagnostics screen, which
        // is where "this surface is behind the host" belongs.
        noteFirstSight(`type ${result.type}`);
        return;
      }
      for (const path of result.tolerated) noteFirstSight(`field ${path}`);
      for (const value of result.unknownValues) noteFirstSight(`value ${value}`);
      this.dispatch(result.event);
    });

    ws.addEventListener('close', (ev) => {
      // A socket that reconnectNow() replaced closes too, sometimes after its
      // successor is live: it must not null that one or schedule a second dial.
      // (Teardown is the exception: it still records why the last socket ended.)
      if (this.ws !== ws && !this.closed) return;
      this.ws = null;
      this.stopHeartbeat();
      useChatStore.getState().clearReplaying();
      this.history.socketClosed();
      // Record WHY, before the early return — a close during teardown is still
      // the last thing that happened to this socket (spec/12 § Connection
      // diagnostics screen). A failed connect attempt fires 'close' too, which
      // is what makes `failedAttempts` meaningful on a surface that has never
      // reached 'open'.
      const close = ev as unknown as { code?: number; reason?: string };
      usePresenceStore.getState().noteWsClose({
        code: close.code ?? 0,
        reason: close.reason ?? '',
        at: Date.now(),
      });
      if (this.closed) return;
      // A 4401 REFUSING this credential is not a link that dropped. Retrying
      // cannot fix a refusal — it would report "reconnecting" for ever while the
      // server has already said no. Announce it on the same channel a REST 401
      // uses, so the shell drops the credential and shows sign-in with a reason.
      // The rule is shared with the phone (`verdictOfClose` in @patch/wire): an
      // expired credential is renewed and the session kept, a server that failed
      // checking the hello is dialled again, and only a refusal signs out.
      const verdict = this.frameVerdict ?? verdictOfClose(close.code, close.reason);
      this.frameVerdict = null;
      if (verdict?.kind === 'refused') {
        this.endUnauthenticated(verdict.reason);
        return;
      }
      if (verdict?.kind === 'expired') {
        this.renewAndRedial();
        return;
      }
      if (verdict?.kind === 'server too old') this.sayCannotRenew(verdict.protocol);
      // The server refused the hello as too old: this page's bundle predates the
      // protocol. Reload for the current one; do not redial the same hello.
      if (close.code === CLOSE_CLIENT_TOO_OLD) {
        this.endClientTooOld('bundle');
        return;
      }
      // No exit frame will come down a dead socket: end the shells here so
      // none of them keeps claiming to be live.
      useTerminalStore.getState().interrupt('connection lost, reconnecting');
      usePresenceStore.getState().setConnection('reconnecting');
      // The server said it is going away and when it is back: dial at once
      // rather than waiting out a backoff, and show 'Restarting' live.
      if (close.code === CLOSE_SERVER_RESTARTING) {
        usePresenceStore
          .getState()
          .setRestarting({ version: restartingVersion(close.reason), at: Date.now() });
        this.restartingUntil = Date.now() + RESTART_WINDOW_MS;
        this.openOnce();
        return;
      }
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // 'close' will follow; nothing to do here. Browsers don't expose the
      // close reason on errored sockets.
    });
  }

  /**
   * Dial immediately, abandoning the backoff wait (spec/12 § Connection
   * diagnostics screen — Retry now). Backoff resets to its first step so a
   * subsequent failure doesn't resume at the 30s ceiling.
   */
  reconnectNow(): void {
    if (this.closed) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.backoff = INITIAL_BACKOFF_MS;
    usePresenceStore.getState().setNextRetryAt(null);
    this.stopHeartbeat();
    const existing = this.ws;
    this.ws = null;
    try {
      existing?.close();
    } catch {
      // best-effort: closing an already-dead socket may throw; ignore.
    }
    this.openOnce();
  }

  /**
   * The server refused this surface. TERMINAL: stop dialling and announce it on
   * the channel `main.tsx` listens to, which drops the stored credential and
   * renders the sign-in screen with a reason. An EXPIRED session is a different
   * thing and deliberately does not come here (spec/10 § Surface).
   */
  private endUnauthenticated(reason: string): void {
    this.closed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.stopInputReports();
    this.stopRunningResync();
    usePresenceStore.getState().setConnection('offline');
    window.dispatchEvent(new CustomEvent('patch:credential-rejected', { detail: reason }));
  }

  /**
   * The server said this credential has expired. Renew it with the device key
   * and dial again with the new one: the session stays. A server that will not
   * renew it signs this surface out; one that cannot be reached is asked again
   * on the usual backoff.
   */
  private renewAndRedial(): void {
    usePresenceStore.getState().setConnection('reconnecting');
    void renewSession().then((outcome) => {
      if (this.closed) return;
      if (outcome.kind === 'renewed') {
        this.reconnectNow();
        return;
      }
      if (outcome.kind === 'refused') {
        console.warn('[patch] credential renewal refused:', outcome.reason);
        this.endUnauthenticated(SESSION_EXPIRED);
        return;
      }
      console.warn('[patch] credential renewal failed, trying again:', outcome.reason);
      this.scheduleReconnect();
    });
  }

  /**
   * The credential ran out and the server is below RENEWAL_PROTOCOL, so it
   * cannot renew it. The session stays; say so once and keep dialling, so an
   * updated server is picked up.
   */
  private sayCannotRenew(protocol: number): void {
    console.error(
      `[patch] credential expired; server speaks protocol ${protocol}, renewal needs ${RENEWAL_PROTOCOL}`,
    );
    useUiStore.getState().pushError(errorCopy.title('serverTooOld'), {
      detail: cannotRenewDetail('device'),
      condition: 'serverTooOld',
    });
  }

  /**
   * This client cannot talk to the server as it is. TERMINAL like a refusal: stop
   * dialling. A stale bundle reloads once to fetch the current one; a stale
   * desktop shell, or a reload that did not help, shows the update state.
   */
  private endClientTooOld(what: 'bundle' | 'shell'): void {
    this.closed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.stopInputReports();
    this.stopRunningResync();
    usePresenceStore.getState().setConnection('offline');
    this.ws?.close();
    // The desktop app carries its screens, so reloading brings back the same ones: it fetches the
    // server's instead, and reloads onto them.
    const bridge = getDesktopBridge();
    if (what === 'bundle' && bridge?.updateWebBundle) {
      void bridge.updateWebBundle().then(
        (result) => {
          if (result === 'current') usePresenceStore.getState().setUpdateNeeded('shell');
        },
        (err: unknown) => {
          console.error("updating the app's screens failed", err);
          usePresenceStore.getState().setUpdateNeeded('bundle');
        },
      );
      return;
    }
    if (what === 'bundle' && reloadForCurrentBundle() === 'reloading') return;
    usePresenceStore
      .getState()
      .setUpdateNeeded(what === 'shell' || getDesktopBridge() ? 'shell' : 'bundle');
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    let delay = this.backoff;
    if (this.restartingUntil > Date.now()) {
      delay = RESTART_RETRY_MS;
    } else {
      this.restartingUntil = 0;
      // The restart took longer than announced: it is an outage now, not a restart.
      usePresenceStore.getState().setRestarting(null);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    }
    usePresenceStore.getState().setNextRetryAt(Date.now() + delay);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      usePresenceStore.getState().setNextRetryAt(null);
      this.openOnce();
    }, delay);
  }

  private dispatch(event: WireEvent): void {
    // A refused ask (unknown chat, host error) will never be followed by a last
    // chunk, so the loading state ends here rather than sitting there forever.
    if (event.type === 'chat.error' && typeof event.chatId === 'string') {
      useChatStore.getState().setReplaying(event.chatId, false);
      // A refusal (out of band, not a turn's recorded error) answers the ask.
      if (event.seq === undefined) this.history.abandon(event.chatId);
    }
    // Heartbeat pong (patch/todo.md train-internet resilience): the server acks
    // every surface.heartbeat. The first ack arms the zombie-socket watchdog;
    // `lastInboundAt` was already stamped by the message listener. Nothing else
    // to do — swallow it before the stores ever see it.
    if (event.type === 'surface.heartbeat_ack') {
      this.pongSupported = true;
      return;
    }
    // Terminal session stream (spec/14 § Terminal). Per-surface by construction
    // — the hub only routes these to the surface that opened the session — so
    // they go straight into the terminal store, never the chat stores.
    if (
      event.type === 'patch.terminal.ready' ||
      event.type === 'patch.terminal.output' ||
      event.type === 'patch.terminal.command-exit' ||
      event.type === 'patch.terminal.exit' ||
      event.type === 'patch.terminal.error'
    ) {
      useTerminalStore.getState().ingest(event);
      return;
    }
    // Host search stream (spec/14 § File browser — ⌘⇧F). Per-surface by the
    // same construction as terminal output above.
    if (event.type === 'patch.host_search.result' || event.type === 'patch.host_search.done') {
      useHostSearchStore.getState().ingest(event);
      return;
    }
    // spec/14 § File browser — live updates: a file on this chat's folder
    // just landed a real write on disk (the editor's own save, another
    // surface's save, or the agent's own Edit/Write/NotebookEdit). Not a
    // chat-timeline event — recorded straight into uiStore, where
    // `BrowsePanel` (EditorRail.tsx) picks it up and invalidates its own
    // TanStack Query caches. Never reaches chatStore/applyEvents.
    if (event.type === 'patch.file_changed') {
      useUiStore.getState().recordFileChanged(event.chatId, event.path);
      return;
    }
    // Auth identity from hello.
    if (event.type === 'auth.ok') {
      signalLinkBack();
      useUiStore.getState().endCondition('serverTooOld');
      // A credential not bound to this device's key (sign-in by approval, a
      // desktop join, a local credential) binds it now, so it renews when it
      // runs out.
      ensureDeviceKey(event.protocol).catch((err: unknown) =>
        console.error('[patch] could not register this device key:', (err as Error).message),
      );
      usePresenceStore.getState().setIdentity(event.accountId, event.surfaceId);
      // The greeting carries EVERY registered host with its presence and the
      // server's cached reports, so the Hosts list is complete from the first
      // frame — including hosts that are asleep and will never announce
      // themselves.
      usePresenceStore.getState().setHosts(event.hosts);
      useServerMoveStore.getState().set(event.serverMove ?? null);
      // Live update (spec/14 § Live updates): the server reports the bundle it
      // serves on every auth.ok. A deploy restarts the server, so this
      // reconnect delivers the new hash — reload if it changed.
      serverBundle = event.webBundleHash ?? null;
      onServerVersion(event.webBundleHash);
      // Start heartbeat once authenticated. Pause if document is currently
      // hidden (visibility handler will resume on foreground).
      if (typeof document === 'undefined' || !document.hidden) {
        this.startHeartbeat();
      } else {
        // A fresh connection is read as visible; one made while the window is
        // hidden (a reconnect behind another app) has to say so, or the chat
        // open in it is taken as being looked at and its toasts are withheld.
        this.safeSend({ type: 'surface.backgrounded' });
      }
      // Unlike the heartbeat, input reports carry on while the window is
      // hidden: typing in another app is exactly what they exist to see.
      this.startInputReports();
      this.startRunningResync();
      // spec/05 § Speech engines — what this device can run for a direct call.
      (this.speechEngines ??= startSpeechEngineReports((e) => this.safeSend(e))).report();
      // Resend this surface's currently-open chat: a reconnect starts the
      // server's record afresh. `null` when nothing is open is itself the
      // state to announce, not a no-op to skip.
      this.send({ type: 'chat.focus_change', chatId: focusedChatId(useLayoutStore.getState()) });
      // The hub reads `chatId: null` as "unsubscribe from everything" and
      // clears this socket's watched chats. Resume the feed now that the focus
      // frame is behind us: it re-subscribes every held chat and catches each
      // up from the cursor this surface holds.
      this.resumeFeed();
      // spec/14 § Composer — push every draft the server never confirmed
      // (typed while offline, or a save that failed mid-flight) now that the
      // link is back.
      useComposerDraftStore.getState().resendPendingOnReconnect();
      useDraftStore.getState().resendPendingOnReconnect();
      return;
    }
    if (event.type === 'auth.revoked') {
      // The server is telling us the credential is dead, ahead of the close.
      // Same outcome, said sooner — the shell drops it and shows sign-in NOW,
      // rather than "on next load" with a banner in the meantime.
      this.endUnauthenticated(event.reason);
      return;
    }
    if (event.type === 'auth.expired') {
      // The credential aged out rather than being revoked. The close that
      // follows renews it, or says the server is too old to; nothing to say yet.
      this.frameVerdict = verdictOfFrame(event);
      return;
    }
    if (event.type === 'server.move.progress') {
      useServerMoveStore.getState().set(event.move);
      return;
    }
    if (event.type === 'host.online') {
      usePresenceStore.getState().setHostOnline(event.hostId, true);
      // A returning host's events reach this surface live from the server's
      // record; there is no history to ask for.
      // The server flushes its buffer, but a copy lost to a flap at flush time
      // would never arrive — redeliver every still-pending input so
      // queued-while-offline turns land promptly and any lost one heals
      // (idempotent; the host dedups). spec/12.
      outbox.reconnected();
      return;
    }
    if (event.type === 'host.offline') {
      usePresenceStore.getState().setHostOnline(event.hostId, false, event.reason);
      useTerminalStore
        .getState()
        .interrupt('machine offline, waiting for it to return', event.hostId);
      return;
    }
    if (event.type === 'host.unauthenticated') {
      // A backend on a NAMED host has no usable credential — on boot and on a
      // refused query. Dropping it is what once produced a silent app: you
      // could open a chat, type and send, and the turn simply never ran. It is
      // authoritative "not connected" for that (host, backend) pair only —
      // another host's credential is unaffected.
      usePresenceStore.getState().setHostAccount({
        type: 'host.account',
        hostId: event.hostId,
        backendId: event.backendId,
        connected: false,
        accountEmail: null,
      });
      return;
    }
    if (event.type === 'host.host') {
      usePresenceStore.getState().setHostReport(event);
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
      // Loaded on demand: the preferences store reaches `api/rest.js`, and this
      // module is imported by the chat store, so a static import would drag the
      // REST client into every test that only wants the chat store. `apply`
      // keeps the higher version, so a late-resolving import cannot regress it.
      void import('../stores/preferencesStore.js').then((m) =>
        m.usePreferencesStore.getState().apply(state),
      );
      setCallDetail(event.settings.developerLogging === true);
      return;
    }
    if (event.type === 'chats.moved') {
      announceChatsMoved();
      return;
    }
    // spec/16 § Timers and alarms — every live timer, in the greeting and after each change.
    if (event.type === 'timers.changed') {
      void import('../stores/timersStore.js').then((m) =>
        m.useTimersStore.getState().apply(event.timers),
      );
      return;
    }
    // spec/16 § Glance cards — every card, in the greeting and after each change.
    if (event.type === 'cards.changed') {
      void import('../stores/cardsStore.js').then((m) =>
        m.useCardsStore.getState().apply(event.cards),
      );
      return;
    }
    // spec/09 § bell — the agent-notification log changed; refetch.
    if (event.type === 'notifications.changed') {
      void import('../stores/notificationsStore.js').then((m) =>
        m.useNotificationsStore.getState().load(),
      );
      return;
    }
    if (event.type === 'host.account') {
      const previous = usePresenceStore.getState().hosts[event.hostId]?.accounts[event.backendId];
      const fingerprint = (
        account: Pick<NonNullable<typeof previous>, 'connected' | 'accounts'> | undefined,
      ): string =>
        JSON.stringify([
          account?.connected,
          account?.accounts?.map((a) => [a.id, a.kind, a.connected]),
        ]);
      if (fingerprint(previous) !== fingerprint(event))
        void import('../lib/models.js').then((m) => m.refreshModelsForHost(event.hostId));

      // Addressed to ONE (host, backend) pair and stored as such. Flattening it
      // into an account-wide slot is what let a logged-out host block sending
      // in a chat pinned to a host whose credential was fine.
      usePresenceStore.getState().setHostAccount(event);
      // A sign-in this app started finishes in the user's browser. Confirm it
      // with a toast rather than pulling the app forward over what they are
      // doing. Only for that sign-in: a restarting host also goes from
      // signed-out to signed-in, and that says nothing.
      if (
        previous !== undefined &&
        previous.connected !== true &&
        event.connected === true &&
        takeSignInConfirm()
      ) {
        getDesktopBridge()?.notify?.({
          title: 'Signed in',
          body: `${providerDescriptor(providerForBackendId(event.backendId)).label} is connected.`,
          kind: 'sign-in',
        });
      }
      return;
    }
    // spec/04 § Folders — that host's designated roots + recently-used folders,
    // sent whole on connect and re-sent on every change (including after an
    // add/remove made from Settings → Hosts → Project folders).
    if (event.type === 'folders.list' || event.type === 'folders.updated') {
      usePresenceStore.getState().setHostFolders(event.hostId, event.roots, event.recent);
      return;
    }
    // The server removed a host from the account (Settings → Hosts → Remove,
    // from any surface). Its credential is revoked; forget it and its reports.
    if (event.type === 'host.removed') {
      usePresenceStore.getState().removeHost(event.hostId);
      return;
    }
    // A meeting was refused because the host has no speech set up: not a failed
    // turn, so no transcript entry. Offer the two routes instead.
    if (event.type === 'chat.error' && event.error.code === 'speech_not_set_up') {
      const hostId = useChatStore.getState().chats[event.chatId]?.hostId ?? '';
      useSpeechSetupStore.getState().open({ chatId: event.chatId, hostId });
      return;
    }
    if (event.type === 'memories.changed') {
      window.dispatchEvent(new Event(MEMORIES_CHANGED_EVENT));
      return;
    }
    // Agent browser live view and hand-off: live-only, never a timeline entry.
    if (event.type === 'patch.browser_view.frame') {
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
    if (event.type === 'patch.browser_view.clipboard') {
      // The answer to this window's own Copy: only the window the user is in writes the clipboard.
      if (event.text !== '' && document.hasFocus()) {
        navigator.clipboard.writeText(event.text).catch((err: unknown) => {
          useUiStore.getState().pushError(errorCopy.failed('copy'), {
            detail: err instanceof Error ? err.message : String(err),
          });
        });
      }
      return;
    }
    if (event.type === 'meeting.state') {
      useMeetingStore.getState().apply(event.chatId, event.meeting);
      return;
    }
    // spec/04 § Tasks — the server-owned areas and tasks, whole list each time.
    if (event.type === 'tasks.state') {
      useTasksStore.getState().apply(event);
      return;
    }
    // spec/14 § New chat drafts — server-owned, same shape as composer drafts.
    if (event.type === 'new_chat_draft.list') {
      useDraftStore.getState().applyList(event.drafts);
      return;
    }
    if (event.type === 'new_chat_draft.updated') {
      useDraftStore.getState().applyUpdated(event.draft, event.updatedAt);
      return;
    }
    if (event.type === 'new_chat_draft.removed') {
      useDraftStore.getState().applyRemoved(event.id);
      return;
    }
    if (event.type === 'new_chat_draft.attachments_list') {
      useComposerAttachmentStore.getState().applyList(
        event.drafts.map((d) => ({ draftKey: d.id, attachments: d.attachments })),
        'new-chat-draft',
      );
      return;
    }
    if (event.type === 'new_chat_draft.attachments_changed') {
      useComposerAttachmentStore.getState().applyAttachmentsChanged(event.id, event.attachments);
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
      useViewPositionStore.getState().applyUpdated(pos, usePresenceStore.getState().surfaceId);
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
    // spec/14 & spec/15 § Composer → Attachments — independent of the draft text.
    if (event.type === 'composer_draft.attachments_changed') {
      useComposerAttachmentStore
        .getState()
        .applyAttachmentsChanged(event.chatId, event.attachments);
      return;
    }
    if (event.type === 'notify' && event.channel === 'desktop') {
      void showServerNotify(event);
      return;
    }
    // A physical voice device opening/closing a session (spec/16).
    if (event.type === 'device.session') {
      useVoiceStore.getState().setDeviceSession(event.deviceId, event.name, event.active);
      return;
    }
    // spec/07 § A call is a record — the hosts' calls, whole on connect and one at a
    // time as they change. This surface's own call is the one it holds the line of.
    if (event.type === 'call.set' || event.type === 'call.record') {
      const { lostCall, rang } = callSurface.apply(event);
      if (lostCall) playCallSound('ended');
      if (rang) ringIncoming();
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
      void speakInterrupt(event.callId, event.chatId, event.message);
      return;
    }
    // spec/07 ## Permission prompts during voice: if a voice note or call is
    // in flight when a permission request arrives, surface the voice banner
    // (Approve/Deny + "say yes / no"). The spoken answer rides the open audio
    // session's Whisper path; tap works too. This is in ADDITION to the
    // diff-rail path below for file-edit tools.
    if (event.type === 'chat.permission_request') {
      const voice = useVoiceStore.getState();
      // spec/07 ## Permission prompts during voice: only the chat the session is
      // on, and never a question — AskUserQuestion is answered by picking an
      // option on its card, so a yes/no here could only approve an empty answer.
      const sessionChatId = voice.call?.chatId ?? voice.note?.chatId ?? null;
      if (sessionChatId === event.chatId && event.request.tool !== 'AskUserQuestion') {
        const req = event.request;
        const summary = req.description ?? `Approve ${req.tool}?`;
        voice.setPermission({ requestId: event.requestId, chatId: event.chatId, summary });
      }
    }
    // Group 19: file-edit permission requests open the diff editor rail.
    if (event.type === 'chat.permission_request') {
      const tool = event.request.tool;
      if (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') {
        const args = event.request.args;
        if (typeof args === 'object' && args !== null) {
          const a = args as Record<string, unknown>;
          let pending: import('../stores/uiStore.js').PendingDiff | null = null;
          // Group 20: prefer the daemon-attached proposedDiff text when
          // present (canonical source of the user-facing patch). Fall
          // back to reconstructing from raw args for older hosts.
          if (tool === 'Edit' && typeof a['file_path'] === 'string') {
            pending = {
              requestId: event.requestId,
              chatId: event.chatId,
              tool,
              filePath: a['file_path'] as string,
              original: typeof a['old_string'] === 'string' ? (a['old_string'] as string) : '',
              modified: typeof a['new_string'] === 'string' ? (a['new_string'] as string) : '',
            };
          } else if (tool === 'Write' && typeof a['file_path'] === 'string') {
            pending = {
              requestId: event.requestId,
              chatId: event.chatId,
              tool,
              filePath: a['file_path'] as string,
              original: '',
              modified: typeof a['content'] === 'string' ? (a['content'] as string) : '',
            };
          } else if (tool === 'NotebookEdit' && typeof a['notebook_path'] === 'string') {
            pending = {
              requestId: event.requestId,
              chatId: event.chatId,
              tool,
              filePath: a['notebook_path'] as string,
              original: typeof a['old_source'] === 'string' ? (a['old_source'] as string) : '',
              modified: typeof a['new_source'] === 'string' ? (a['new_source'] as string) : '',
            };
          }
          if (pending) {
            // spec/14 § Panes and tabs: no more docked rail to force open —
            // the inline transcript card already offers Approve/Deny on its
            // own; `pendingDiffByChat` just makes the bigger Monaco view
            // available to whichever `FileEditorTab` (if any) is open on
            // this exact path.
            useUiStore.getState().setPendingDiff(pending);
          }
        }
      }
    }
    // spec/07 ## Permission prompts during voice: the host echoes a
    // `chat.permission_response` to surfaces when it resolves a request —
    // notably for the spoken yes/no path, where the surface never sent the
    // response itself. Flip the matching inline permission card to
    // approved/denied (the chat.state echo only settles activity, not the
    // card), and clear any mid-voice banner for that chat. Idempotent with the
    // optimistic local resolve the inline/right-rail tap paths already do.
    if (event.type === 'chat.permission_response' && typeof event.chatId === 'string') {
      // Delivered, whatever the outcome — including a request the host
      // itself denied as expired. See permissionDeliveryTracker.ts.
      permissionDeliveryTracker.ack(event.requestId);
      const decision: 'approve' | 'deny' =
        event.decision === 'deny' || event.approve === false ? 'deny' : 'approve';
      // `resolvePermission` edits the ALREADY-COMMITTED timeline, but the
      // `chat.permission_request` that created the card may still be sitting in
      // the batch window — the request and its echo can arrive in the same
      // frame. Resolving first would find no card, and the request would then
      // commit unresolved: a permission prompt stuck pending forever on a
      // question that was already answered. Land the queue first.
      this.flushStoreQueue();
      // An answer sent after the question had expired: the card resolved
      // optimistically, the host then denied it, so the agent never heard it.
      // Deliver it as an ordinary message rather than dropping it.
      if (decision === 'deny') {
        const card = useChatStore
          .getState()
          .timelines[
            event.chatId
          ]?.find((e) => e.kind === 'permission' && e.requestId === event.requestId);
        const late = card ? lateAnswerMessage(card) : null;
        if (late !== null) void sendMessage(event.chatId, late, []);
      }
      useChatStore
        .getState()
        .resolvePermission(event.chatId, event.requestId, decision, event.answers);
      const pending = useVoiceStore.getState().permission;
      if (pending && pending.requestId === event.requestId) {
        useVoiceStore.getState().setPermission(null);
      }
      return;
    }
    // spec/02 § Questions are not approvals: the host reset a still-
    // outstanding question's deadline because a `chat.focus_change` this
    // surface (or another one) sent named, or stopped naming, its chat. Same
    // batch-window race as `chat.permission_response` above — the request
    // that created the card may still be queued.
    if (event.type === 'chat.permission_expiry_update') {
      this.flushStoreQueue();
      useChatStore.getState().updatePermissionExpiry(event.chatId, event.requestId, event.expiry);
      return;
    }
    // Clear a mid-voice permission banner once the chat leaves the awaiting-
    // permission state (e.g. the spoken "yes"/"no" was parsed host-side and
    // the turn resumed) so the banner doesn't linger after a voice answer.
    if (event.type === 'chat.state') {
      const pending = useVoiceStore.getState().permission;
      if (
        pending &&
        pending.chatId === event.chatId &&
        event.chatStatus !== undefined &&
        event.chatStatus.state !== 'waiting_for_user'
      ) {
        useVoiceStore.getState().setPermission(null);
      }
    }
    // A host refusing an action that has no chat of its own to land on — e.g.
    // `host.update` finding nothing newer, a bad digest, or the download
    // failing — is addressed to no chat (`pending-spawn`). Nothing in the
    // sidebar ever shows that id, so without this the host's own reason sat
    // in a chat no surface displays: the Settings → Hosts "Update" button
    // looked like it had done nothing at all. Surfaced as the same toast every
    // other host refusal in Settings uses (mirrors mobile's hostRefusalStore).
    if (event.type === 'chat.error' && event.chatId === 'pending-spawn') {
      const refused = errorCopy.fromCode(
        { code: event.error.code, message: event.error.message },
        'host',
      );
      useUiStore.getState().pushError(refused.title, { detail: refused.detail });
      useTasksStore.getState().serverRefused();
    }
    // spec/12 § Guaranteed input delivery — retire the pending mark on any
    // outgoing input this event confirms was received (ack / queued / running /
    // reply / error). Must run for `chat.input_ack` too, which applyEvent
    // ignores. Observed BEFORE applyEvent so the delivery flags and the render
    // state settle in one pass.
    // Stays SYNCHRONOUS: the tracker's timers are keyed to when the event
    // actually arrived, not to when the store next commits.
    observeDelivery(event);
    // A history page is one frame carrying many entries (spec/03 § Chat
    // history). Unpack it into the same queue the live path uses — same
    // events, same order, same reducer — and commit immediately rather than
    // waiting out the coalescing frame: there is nothing more coming to
    // coalesce WITH, and the transcript should paint once.
    if (event.type === 'chat.history') {
      const next = this.history.answered(event);
      for (const inner of event.entries) this.dispatch(inner as WireEvent);
      for (const inner of event.pending) this.dispatch(inner as WireEvent);
      for (const inner of event.queued) this.dispatch(inner as WireEvent);
      this.flushStoreQueue();
      const store = useChatStore.getState();
      store.setReplaying(event.chatId, false);
      if (event.turnEnds?.length) store.noteHistoryTurnEnds(event.chatId, event.turnEnds);
      if (next) this.sendHistory(next);
      return;
    }
    if (event.type === 'feed.reset') {
      // This device holds nothing the feed can continue from: reload the chat
      // index, then continue from where the feed is now.
      saveFeedPos(event.feedPos);
      window.dispatchEvent(new Event(CHAT_INDEX_STALE_EVENT));
      return;
    }
    if (
      (event.type === 'chat.state' || event.type === 'chat.spawned') &&
      event.feedPos !== undefined
    ) {
      noteFeedPos(event.feedPos);
    }
    if (event.type === 'chat.state') this.noteArrival(event.chatId, event.status);
    if (event.type === 'chat.spawned') this.noteArrival(event.chatId, 'active');
    if (isDurable(event) && 'chatId' in event && typeof event.chatId === 'string')
      this.history.live(event.chatId, event.seq);
    // Chat events go to chatStore — coalesced, see queueForStore.
    this.queueForStore(event);
  }

  /**
   * Hold a store event for up to one frame so a burst commits once.
   *
   * Ordering is preserved: events are committed in arrival order, and the store
   * applies a batch as a single sequential fold, so the result is identical to
   * applying them one by one.
   */
  private queueForStore(event: WireEvent): void {
    this.storeQueue.push(event);
    if (this.storeFlushTimer !== null) return;
    this.storeFlushTimer = window.setTimeout(() => {
      this.storeFlushTimer = null;
      this.flushStoreQueue();
    }, STORE_BATCH_MS);
  }

  /**
   * Commit everything gathered so far. Safe to call with an empty queue.
   *
   * `applyEvents` folds the whole batch into one `set()` at the end — a throw
   * anywhere in that fold (an edge case the reducer didn't account for) skips
   * that `set()` entirely, so every event in the batch is lost, not just the
   * one that broke: a user message and a tool call could reach the timeline
   * from an earlier, already-committed batch while the assistant's final
   * reply and the `chat.state` that clears the spinner — queued together in
   * the batch that threw — never land, leaving the chat spinning forever with
   * no error on screen. Same remedy as a malformed frame above: fail loud and
   * reload, which re-reads every open chat from the server's record
   * instead of leaving the store's in-memory state silently short.
   */
  private flushStoreQueue(): void {
    if (this.storeQueue.length === 0) return;
    const batch = this.storeQueue;
    this.storeQueue = [];
    try {
      useChatStore.getState().applyEvents(batch);
    } catch (err) {
      reloadOnWireMismatch(`store apply failed: ${(err as Error).message}`);
      return;
    }
    // Keep what we just drew, so reopening this chat — or restarting the app
    // — paints from the device instead of asking the host for it all again
    // (spec/12 § Cold start). Only AFTER the fold succeeded: caching events
    // the store refused would hand the same poison back on the next open.
    // `saveEvents` keeps only the durable ones and is tolerant of a broken
    // store; a cache that cannot be written is simply no cache.
    const byChat = new Map<string, unknown[]>();
    for (const event of batch) {
      const chatId = (event as { chatId?: unknown }).chatId;
      if (typeof chatId !== 'string') continue;
      const list = byChat.get(chatId);
      if (list) list.push(event);
      else byChat.set(chatId, [event]);
    }
    for (const [chatId, events] of byChat) {
      const span = this.history.span(chatId);
      if (span) void saveEvents(chatId, events, span);
    }
  }
}

/** Window-raise + chime per spec/14 ## Manager incoming-call UX. */
function ringIncoming(): void {
  // In the Electron desktop shell the renderer's window.focus() cannot
  // foreground a backgrounded window on macOS — route through the main
  // process via the preload bridge. Fall through to window.focus() for the
  // plain browser surface (where it does bring the tab forward).
  const bridge = getDesktopBridge();
  if (bridge?.requestRaise) {
    bridge.requestRaise();
  } else {
    window.focus();
  }
  try {
    playChime();
  } catch {
    // chime is best-effort; don't crash the dispatcher
  }
}

function playChime(): void {
  // Single-shot 880Hz tone via Web Audio API. Per spec — one short tone.
  // Peak gain 0.06 (~-10dB below the original 0.2, which read as too loud).
  // The 0.001 floor either side is a floor, not silence:
  // exponentialRampToValueAtTime cannot target 0.
  const Ctx =
    (
      window as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      }
    ).AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;
  const ctx = new Ctx();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 880;
  osc.type = 'sine';
  gain.gain.setValueAtTime(0.001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.05);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.7);
}

export function defaultWsUrl(): string {
  return serverWsUrl('/ws');
}

// Module-level active connection. AppShell registers its PatchWs here on mount
// so leaf routes that aren't prop-threaded the socket (Settings, Menubar) can
// still emit surface→host events without prop-drilling. NO FALLBACK: sending
// when nothing is connected throws (PatchWs.send) so the caller surfaces it.
let activeWs: PatchWs | null = null;
export function setActiveWs(ws: PatchWs | null): void {
  activeWs = ws;
}
export function getActiveWs(): PatchWs | null {
  return activeWs;
}

const FEED_POS_KEY = 'patch.feedPos';
/** Raised when the chat index must be reloaded from the server (a `feed.reset`). */
export const CHAT_INDEX_STALE_EVENT = 'patch:chat-index-stale';

/** The account's memories changed: a Memories page on screen reloads. */
export const MEMORIES_CHANGED_EVENT = 'patch:memories-changed';

/** The last account-feed position this device holds, or null when it holds none. */
function loadFeedPos(): number | null {
  try {
    const raw = window.localStorage.getItem(FEED_POS_KEY);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  } catch {
    // Storage refused (private mode, quota): the feed starts over with a reset.
    return null;
  }
}

function saveFeedPos(pos: number): void {
  try {
    window.localStorage.setItem(FEED_POS_KEY, String(pos));
  } catch {
    // As above: without storage the next connect reloads the index.
  }
}

function noteFeedPos(pos: number): void {
  const held = loadFeedPos();
  if (held === null || pos > held) saveFeedPos(pos);
}
