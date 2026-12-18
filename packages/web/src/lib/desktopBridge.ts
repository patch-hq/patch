// desktopBridge — typed accessor for the Electron preload surface
// (packages/desktop/src/preload.ts, exposed on window.patch). Returns
// undefined in the browser, where these hooks don't exist. NO FALLBACK: the
// browser surface simply has no desktop bridge, and callers no-op.

import { useEffect, useState } from 'react';
import type { NotifyActions, NotifyKind, Open, Timer } from '@patch/wire';

/** What main asks the renderer to actually send (spec/09 § Notification actions). */
export type NotificationSendPayload = {
  requestId: string;
  chatId: string;
  intent:
    | { kind: 'reply'; text: string }
    | { kind: 'permission'; requestId: string; decision: 'approve' | 'deny' }
    | { kind: 'question_answer'; requestId: string; questionText: string; answer: string }
    | { kind: 'ignore' };
};

export interface PatchDesktopBridge {
  /**
   * spec/05 § Desktop packaging → Window chrome: true when the shell drew this
   * platform's document windows with NO native title bar, so the SPA runs to
   * the window's top edge and the macOS traffic lights float over its
   * top-left. The renderer reserves their strip and supplies a drag region —
   * see `lib/windowChrome.ts`. A plain value rather than an IPC call because
   * the layout needs it on the first paint. Undefined in a browser, which has
   * no shell and no window chrome to compensate for.
   */
  overlayTitleBar?: boolean;
  /**
   * The server this window's data comes from, when the page is served from the app's own
   * screens on a loopback address (spec/05 § Desktop web bundle). Absent in a browser and on
   * shells that still load the page from the server, where the page's own origin is the server.
   */
  serverOrigin?: string;
  /**
   * The server refused this page's screens as too old: fetch the server's, run them and reload.
   * 'applied' means this window is reloading; 'current' that there is nothing newer to run.
   * Absent in a browser and on shells that load the page from the server.
   */
  updateWebBundle?(): Promise<'applied' | 'current'>;
  /** The desktop log since `sinceMs`, one line per event (spec/21). */
  readUiLog?(sinceMs: number): Promise<string>;
  /** Save a file into Downloads under a free name; resolves with its path. Absent on shells that predate it. */
  saveDownload?(name: string, bytes: Uint8Array): Promise<string>;
  /** This computer's OS, e.g. "macOS 26.3". */
  systemVersion?: string;
  /** The installed desktop app's own version, which a web bundle update does not change. */
  shellVersion?: string;
  /** This computer's fixed id and name, or why the shell could not give them. */
  deviceIdentity?: { deviceId: string; deviceName: string } | { error: string };
  /**
   * The real filesystem path of a File dropped onto the window — how a dropped
   * folder becomes a chat's working folder. Absent in a browser, which never
   * learns a path, and on shells that predate it.
   */
  pathForFile?(file: File): string;
  /** The per-device master notifications switch, owned by main (the tray menu flips it too). */
  notificationsOff?(): Promise<boolean>;
  setNotificationsOff?(off: boolean): Promise<void>;
  onNotificationsOffChange?(cb: (off: boolean) => void): () => void;
  /**
   * spec/09 § `### desktop` — show a native OS toast. Only the main process can
   * reach Electron's Notification, so an inbound `notify { channel: 'desktop' }`
   * goes out through IPC. Undefined in a plain browser, which never receives
   * that frame anyway (it authenticates as a `web` surface).
   */
  notify?(payload: {
    title: string;
    body: string;
    chatId?: string;
    /** `kind: 'host-health'`: the host the click opens in Settings → Hosts. */
    hostId?: string;
    priority?: 'silent' | 'normal' | 'urgent';
    /**
     * spec/09 § Batch check-in — `'batch'` lands the click on the batch view.
     * Open: a kind a newer server added is passed through; the shell treats a
     * kind it does not know as a plain chat notification.
     */
    kind?: Open<NotifyKind>;
    actions?: NotifyActions;
  }): void;
  /**
   * spec/09 § Notification actions — main decided a Reply/Approve/Deny/
   * option/quickReply tap on a desktop toast means something, and hands it
   * here to actually send: this renderer owns the live WS and the
   * guaranteed-delivery trackers a background Electron process does not.
   * Undefined on a shell that predates it, and always in the browser (which
   * has no native toast to answer).
   */
  onNotificationSend?(cb: (payload: NotificationSendPayload) => void): () => void;
  /** The renderer's answer back — did the send actually go out. */
  notificationSendResult?(requestId: string, ok: boolean): void;
  /**
   * spec/16 § Timers and alarms — every live timer, so main can ring one
   * natively while the window is hidden (page timers are throttled there).
   */
  timersChanged?(timers: Timer[]): void;
  /** The Stop button on a ringing timer's native notification. */
  onTimerStop?(cb: (e: { timerId: string }) => void): () => void;
  openChat?(id: string): void;
  onNavigate?(cb: (e: { path: string }) => void): () => void;
  /** ⌃Space global hotkey → start a voice note (target thread). */
  onStartVoiceNote?(cb: (e: { thread: string }) => void): () => void;
  /** Menu-bar phone → start a voice call (target thread). */
  onStartVoiceCall?(cb: (e: { thread: string }) => void): () => void;
  /**
   * Meeting mode: the shell's native helper taps the system's audio (a Core
   * Audio tap, so no screen is shared) and streams it as 16 kHz mono PCM16.
   * `startSystemAudio` rejects, with the helper's own message, if it cannot
   * start (e.g. System Audio Recording not allowed). Absent on a shell that
   * predates it.
   */
  startSystemAudio?(): Promise<void>;
  /**
   * Where meeting mode's three macOS permissions stand (null off macOS). Call
   * audio reads `unknown` until it has been tried. Absent on a shell that predates it.
   */
  getMeetingPermissions?(): Promise<MeetingPermissions | null>;
  /** Ask macOS for one; rejects with the helper's message when call audio is refused. */
  requestMeetingPermission?(kind: MeetingPermissionKind): Promise<MeetingPermissionState>;
  stopSystemAudio?(): void;
  onSystemAudio?(cb: (pcm: Uint8Array) => void): () => void;
  /** The tap stopped without being asked to. */
  onSystemAudioFailed?(cb: (e: { message: string }) => void): () => void;
  /**
   * Meeting mode: names who is lit up on the call, read from the calling app
   * through macOS Accessibility. `onMeetingSpeakersFailed` carries the helper's
   * own message (e.g. Accessibility not allowed). Absent on a shell that predates it.
   */
  /**
   * spec/02 § Browser — In the Patch app. The agent's tabs, when the host on
   * this host keeps its browser in this app: a large view shows the tab
   * itself laid over its place in the window. `onInput` says the user pressed
   * or typed in a tab being shown. Absent on a shell that predates it.
   */
  agentBrowser?: {
    owns(targetId: string): Promise<boolean>;
    show(targetId: string, rect: { x: number; y: number; width: number; height: number }): void;
    hide(targetId: string): void;
    onInput(cb: (e: { targetId: string }) => void): () => void;
  };
  /** Opt-in raw meeting recording to disk; `end` resolves with the folder, null if nothing was written. */
  recordMeetingChunk?(lane: string, pcm: Uint8Array): void;
  endMeetingRecording?(): Promise<string | null>;
  startMeetingSpeakers?(): void;
  stopMeetingSpeakers?(): void;
  onMeetingSpeakers?(cb: (e: { participants: string[]; speaking: string[] }) => void): () => void;
  onMeetingSpeakersFailed?(cb: (e: { message: string }) => void): () => void;
  /** The shell saw a calling app open (`started`) or let go of (`ended`) the mic. */
  /** Whether the shell's call detection is running; `off` is a standing error. */
  getMeetingDetection?(): Promise<{ off: boolean; message: string | null }>;
  onMeetingDetection?(cb: (e: { off: boolean; message: string | null }) => void): () => void;
  onMeetingSignal?(cb: (e: { phase: 'started' | 'ended'; app: string }) => void): () => void;
  /**
   * spec/14 ## Manager incoming-call UX: raise the main window to the
   * foreground when a server-triggered call arrives. The renderer's
   * `window.focus()` does NOT foreground a backgrounded Electron window on
   * macOS — only the main process (BrowserWindow.show()+focus()+app.focus)
   * can. No-op in the browser.
   */
  requestRaise?(): void;
  /** The page holds a new credential: the shell remembers it for the next launch. */
  syncCredential?(credential: string): void;
  /**
   * spec/11 § Version reporting — the desktop shell's own update state. Only the
   * main process can reach electron-updater, so the panel goes through IPC.
   * Undefined in a plain browser, where there is no shell to update; the panel
   * omits the shell row entirely rather than showing an empty one.
   */
  getUpdaterState?(): Promise<DesktopUpdaterState>;
  /**
   * spec/09 § Presence heuristic — milliseconds since the last input anywhere
   * on the host. Absent on shells that predate it, and in a browser.
   */
  getSystemIdleMs?(): Promise<number>;
  /**
   * spec/09 § Presence heuristic — idle time plus `away` while the host is
   * locked or asleep. Absent on shells that predate it, which have only
   * `getSystemIdleMs`.
   */
  getSystemPresence?(): Promise<{ idleMs: number; away?: 'locked' | 'asleep' }>;
  /** Fires when `away` may have changed (lock, unlock, sleep, wake); returns the unsubscribe. */
  onSystemAwayChange?(cb: () => void): () => void;
  /**
   * spec/02 § Desktop app and the local host — whether this Mac runs a
   * host, and installing one with a freshly minted pairing code. Absent in a
   * browser and on shells that predate it.
   */
  /**
   * Show macOS's own notification permission prompt, once per device. Present
   * only in a Mac shell: nothing else has a prompt to show.
   */
  askNotifications?(): Promise<void>;
  /** Whether macOS has already been asked (the prompt is shown once per device). Mac shell only. */
  notificationsAsked?(): Promise<boolean>;
  /** spec/05 § Keep running — whether the operating system starts the app at login; what it holds, not a copy. */
  openAtLogin?: {
    get(): Promise<OpenAtLoginState>;
    set(on: boolean): Promise<OpenAtLoginState>;
  };
  localHost?: {
    status(): Promise<{ installed: boolean; hostId: string | null }>;
    /** Kill the host process on this computer and start a fresh one. */
    restart(): Promise<void>;
    /** Whether the host on this computer answers its control socket. Absent on shells that predate it. */
    responding?(): Promise<boolean>;
    onRespondingChange?(cb: (responding: boolean) => void): () => void;
    /** The name the person gave this computer, not its network hostname. */
    defaultName(): Promise<string>;
    install(
      code: string,
      name?: string,
    ): Promise<{ ok: boolean; exitCode: number | null; output: string }>;
  };
  /**
   * spec/07 § Dictation engines (`local`) — Parakeet run by the desktop app on
   * this computer, from its own downloaded copy of the models. `start` rejects,
   * naming what is missing, when they are not downloaded. Absent in a browser
   * and on shells that predate it.
   */
  localStt?: {
    status(): Promise<{ installed: boolean; missing: string[]; downloadBytes: number }>;
    download(onProgress: (p: { received: number; total: number }) => void): Promise<void>;
    /** Resolves with the unsubscribe for the events once the dictation is running. */
    start(
      onEvent: (ev: { type: 'partial'; text: string } | { type: 'error'; message: string }) => void,
    ): Promise<() => void>;
    push(pcm: Int16Array): void;
    finish(): Promise<string>;
    cancel(): void;
    /** A direct call's speech to text: one utterance read once. */
    read(pcm: Int16Array): Promise<string>;
  };
  /**
   * spec/07 § Direct calls — Kokoro run by the desktop app on this computer,
   * from its own downloaded copy of the model. `speak` rejects, naming what is
   * missing, when it is not downloaded. Absent in a browser.
   */
  localTts: {
    status(): Promise<{
      installed: boolean;
      missing: string[];
      downloadBytes: number;
      voices: string[];
      model: string;
    }>;
    download(onProgress: (p: { received: number; total: number }) => void): Promise<void>;
    /** 24 kHz mono PCM16. */
    speak(text: string, voice: string, speed: number): Promise<Int16Array>;
  };
  /**
   * Put PNG bytes on the system clipboard as an image, via the shell's native
   * clipboard. Chromium's async clipboard rejects an image write in the packaged
   * app, so the desktop shell does it in the main process. Absent in a browser
   * and on shells that predate it.
   */
  copyImagePng?(png: Uint8Array): Promise<void>;
  /**
   * Open a file with its default app, or reveal it in the file manager, on the
   * host the shell runs on. Only meaningful for a file the shell's own host
   * wrote. Absent in a browser and on shells that predate it.
   */
  openPath?(path: string, mode: 'file' | 'folder'): Promise<void>;
  /** Run a check now and resolve with the resulting state. */
  checkForUpdates?(): Promise<DesktopUpdaterState>;
  /** Report what an update banner showed (or that it cleared) to the shell's updater log. */
  logUpdateBanner?(shown: boolean, text: string): void;
  /** Subscribe to state pushes from main (download progress, errors). */
  onUpdaterState?(cb: (state: DesktopUpdaterState) => void): () => void;
  /**
   * Tell the shell since when this page has been behind the server's web bundle,
   * or null when it is current. The shell folds it into its one restart state.
   */
  pageStale?(since: string | null): void;
  /** Shells up to 1.1.2901 only: a deploy landed, check the feed now. Superseded by `pageStale`. */
  checkForUpdateNow?(): void;
  /**
   * Quit, apply the staged update, relaunch. Reached only from a control the
   * user pressed.
   */
  installUpdate?(): void;
  /**
   * spec/14 § Links and the web panel — ask the shell to SHOW a page in the
   * right-docked web panel. This is Patch showing you something (a
   * preview; artifacts are tabs, not this panel). A link the user clicks can land in the same panel, but it gets
   * there in the main process (the shell's own link policy decides from the
   * click's gesture), never through this bridge.
   */
  openPanel?(url: string): void;
  /**
   * Ask the shell to CLOSE the right-docked web panel.
   */
  closePanel?(): void;
  /**
   * Tell the shell which chat this window has open (null = none). The shell
   * publishes the chat in the front window to a local file for other tools
   * (Foreman) — see `lib/frontChat.ts`.
   */
  reportOpenChat?(chat: {
    chatId: string | null;
    name: string | null;
    folder: string | null;
  }): void;
  /**
   * Width (px) the web panel currently occupies, pushed by main whenever it
   * opens, resizes or closes (0 = closed). The app insets itself by exactly
   * that much so it is a SIDE panel, not an overlay.
   */
  onPanelInset?(cb: (e: { width: number }) => void): () => void;
  /**
   * spec/14 § Links and the web panel — the divider between the Patch UI and
   * the panel is being dragged to `width` px. Undefined in the browser, which
   * has no native panel to resize.
   */
  resizePanel?(width: number): void;
  /** Double-click on the panel divider: back to the default share. */
  resetPanelWidth?(): void;
  /**
   * spec/14 § New windows — open `path` (an in-app SPA route, e.g.
   * `/chats/<id>?sidebar=hidden` or `/sidebar-window`) in a NEW, independent
   * Electron window rather than navigating this one. Distinct from
   * `openPanel`: this is a real second window (own titlebar, own socket),
   * not a docked side panel. Undefined in a plain browser, where the caller
   * falls back to `window.open` — see `lib/newWindow.ts`. `size` asks for an
   * opening size (the detached sidebar wants a sidebar's width, not a
   * document's); omitted, the shell uses its ordinary window size.
   */
  openWindow?(path: string, size?: { width: number; height: number }): void;
}

/** What the update banner shows; the shell's answer to "is there something to restart for". */
export type RestartState = 'none' | 'preparing' | 'ready' | 'installing' | 'failed';

/**
 * Mirror of the shell's UpdaterState (packages/desktop/src/updater.ts) as it
 * arrives over IPC.
 */
export interface DesktopUpdaterState {
  currentVersion: string;
  gitSha: string | null;
  builtAt: string | null;
  feedUrl: string | null;
  /** Non-null when the shell CANNOT update, with the specific reason why. */
  disabledReason: string | null;
  lastCheckedAt: string | null;
  lastResult: 'up-to-date' | 'update-available' | 'downloaded' | 'error' | null;
  lastError: string | null;
  /** What lastError was about: a background check, or the user's Restart. */
  lastErrorKind: 'check' | 'install' | null;
  availableVersion: string | null;
  downloaded: boolean;
  checking: boolean;
  /** When this shell or its page first fell behind — what the banner escalates on. */
  staleSince: string | null;
  /** Absent from shells up to 1.1.2901. */
  restart?: RestartState;
}

/** Whether the OS starts the app at login (spec/05 § Keep running). */
export interface OpenAtLoginState {
  /** False where the app cannot register itself, so a switch would do nothing. */
  available: boolean;
  enabled: boolean;
}

export function getDesktopBridge(): PatchDesktopBridge | undefined {
  /* v8 ignore next -- jsdom (the test environment) always defines `window`; this SSR/non-DOM guard cannot be exercised under vitest+jsdom. */
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { patch?: PatchDesktopBridge }).patch;
}

/**
 * The shell's own updater state, live. `null` in a browser (no bridge) and
 * until the first `getUpdaterState()` resolves.
 *
 * The ONE place that subscribes to shell updater state, so UpdateBanner
 * and UpdateBanner read the same value instead of each polling their own —
 * two independent reads of "has the shell finished downloading?" is how they
 * used to drift and show a Restart prompt and a Reload prompt for the same
 * deploy at once.
 */
export function useDesktopUpdaterState(): DesktopUpdaterState | null {
  const [state, setState] = useState<DesktopUpdaterState | null>(null);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.getUpdaterState) return;
    let live = true;
    void bridge.getUpdaterState().then((s) => {
      if (live) setState(s);
    });
    const off = bridge.onUpdaterState?.((s) => setState(s));
    return () => {
      live = false;
      off?.();
    };
  }, []);

  return state;
}

export type MeetingPermissionKind = 'microphone' | 'callAudio' | 'accessibility';
export type MeetingPermissionState = 'granted' | 'missing' | 'unknown';
export type MeetingPermissions = Record<MeetingPermissionKind, MeetingPermissionState>;

/**
 * Record in the shell's updater log whether an update prompt is on screen and
 * what it says. No bridge (a browser) → nothing to record into, not an error.
 */
export function useLogUpdateBanner(source: 'desktop' | 'web', text: string | null): void {
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.logUpdateBanner) return;
    bridge.logUpdateBanner(text !== null, `${source}: ${text ?? 'cleared'}`);
  }, [source, text]);
}
