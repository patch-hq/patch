// Electron main process — group 19 desktop shell.
//
// Surfaces:
//   - Main BrowserWindow loads the screens this app carries, or in a run from source
//     PATCH_DESKTOP_SERVER_URL (default: the vite dev server on :5173).
//   - System tray (macOS menu-bar). Click → BrowserWindow popover modeled on
//     design/web-hi-fi-menubar.html (manager + recents). Right-click →
//     context menu (Open Patch / Quit Patch).
//   - Global hotkey `⌃ Space` (configurable later) opens a small frameless
//     voice-note overlay window targeting Manager.
//   - Native macOS notifications via Electron's Notification (better OS
//     integration than web Notification: badges, action centre, sound).
//   - Auto-update via electron-updater against the box's own feed
//     (/api/desktop/latest-mac.yml), with every check outcome recorded and
//     reportable to the Settings panel — see updater.ts and spec/11 § Version
//     reporting.
//
// NO FALLBACK: if the configured server URL is missing in production we
// fail loudly at boot; if a global hotkey fails to register we throw.

import { notificationClickPath } from './notificationTarget';
import { systemLinkPath } from './system-link';
import { parseOpenChat, writeFrontChat } from './front-chat';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { ensureSpotlightIndexed } from './spotlight';
import { APP_BUNDLE_ID, APP_NAME } from './app-id';
import {
  OPENED_AT_LOGIN_ARG,
  openAtLoginState,
  setLinuxAutostart,
  setOpenAtLogin,
  type OpenAtLoginHost,
} from './keep-running';
import { applyMacLoginItem, macLoginItemBlocker, shouldOfferMove } from './app-location';
import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  ClipboardItem,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  safeStorage,
  session,
  desktopCapturer,
  dialog,
  screen,
  shell,
  systemPreferences,
  webContents,
} from 'electron';
import * as inspector from 'node:inspector';
import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  realpathSync,
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
} from 'node:fs';
import {
  logUpdate,
  runningVersion,
  stagedVersion,
  startUpdater,
  updateInsteadOfStarting,
  type UpdaterDeps,
} from './updater-controller';
export { checkForUpdates, getUpdaterState } from './updater-controller';
import {
  HANDOVER_WAIT_SECONDS,
  OPEN_WHILE_INSTALLING_ARG,
  bundleIdOf,
  cancelUpdateWindow,
  showUpdateWindow,
  mustYield,
  shipItLabel,
} from './shipit';
import { boundedStop } from './bounded';
import { globalHotkeys } from './hotkeys';
import { buildContextMenuTemplate } from './context-menu';
import { buildAppMenuTemplate } from './app-menu';
import { saveDownload } from './downloads-save';
import { openableFile } from './open-policy';
import { ifConfirmed } from './local-host-confirm';
import { AGENT_PROFILE_PARTITION, AgentBrowser, agentBrowserEndpointFile } from './agent-browser';
import { blurPasswordFocus } from './secure-input-guard';
import { routeLink, routeWindowOpen } from './link-policy';
import { guardWebview } from './webview-policy';
import { parseWindowSize, type ChildWindowSize } from './window-size';
import { windowChrome } from './window-chrome';
import { parseSavedPlacement, resolvePlacement, type DisplayInfo } from './window-bounds';
import { decideTrayClick } from './tray-toggle';
import { TrayCalls, parseTrayCall, trayCallMenuItems, trayTitle, trayToolTip } from './tray-call';
import { configurePermissions, guardEverySession } from './permissions';
import { askNotificationPermissionOnce } from './notificationPrompt';
import {
  MOUNT_DEADLINE_MS,
  MOUNT_PROBE,
  diagnosticPage,
  isDiagnosticPage,
  isServerError,
  retryDelay,
  shouldRetryLoad,
  type LoadFailure,
} from './load-diagnostic';
import {
  ensureHostAnswering,
  hostProcess,
  installLocalHost,
  localHostStatus,
  serverOrigin,
} from './local-host';
import { LocalSttController } from './local-stt-controller';
import { modelDir } from './local-stt-models';
import { SherpaAccurateEngine, SherpaLiveEngine } from './local-stt-workers';
import { KOKORO_WARM_INTERVAL_MS, LocalTtsController, SherpaKokoroEngine } from './local-tts';
import { SystemPresence } from './system-presence';
import { loadFirstRun, type SetupChoice } from './first-run-api';
import { NotificationsMaster } from './notificationsMaster';
import {
  soundFile,
  soundPlayer,
  toastSound,
  type NotifyPriority,
  type ToastSoundName,
} from './toastSound';
import { RING_REPEAT_MS, TimerRinger, TimerSounds, type RingingTimer } from './timer-ring';
import {
  MeetingDetector,
  SystemAudio,
  callingAppsIn,
  helperPath,
  probeSystemAudio,
  superviseMicWatch,
} from './meeting-audio';
import {
  readMeetingPermissions,
  requestMeetingPermission,
  type MeetingPermissionDeps,
  type MeetingPermissionKind,
} from './meeting-permissions';
import { watchSpeakers } from './meeting-speakers';
import { MeetingRecorder } from './meeting-recording';
import { machineId } from './machine-id';
import { quietInstanceFromEnv, standInPermissions } from './quiet-instance';
import { refusal, settleEnv } from './shipped-app';
import { ignoreStreamEpipe, survivesNetworkErrors } from './stdio-guard';
import { initUiLog, readUiLog, uiLog } from './ui-activity-log';
import { attachUiActivityLog } from './ui-activity-hooks';
import {
  buildNotificationExtras,
  decideDesktopIntent,
  type NotifyActionsPayload,
} from './notificationActions';
import { BundleStore } from './web-bundle/store';
import { registerAppScheme, serveApp } from './web-bundle/app-protocol';
import { APP_URL } from './web-bundle/app-scheme';
import { createIpcRegistry } from './ipc-registry';
import { settleSignIn } from './web-bundle/origin-carry-electron';
import { deviceKeyFile, pageStorageFile, readDeviceKey } from './device-key';
import { checkBackend, serveCheck } from './check';
import { osKeyStore } from './key-store';
import { servePageSignIn } from './page-sign-in';
import { WebBundleSync } from './web-bundle/sync';

const machineName = (): string => loadFirstRun().machineName();

/** The app as it ships: not a run from source, nor the copy with the inspector fuse on that tests drive. */
const SHIPPED = app.isPackaged && inspector.url() === undefined;
if (SHIPPED) {
  settleEnv(process.env, process.platform, {
    ...userInfo(),
    tmpdir: () =>
      execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim(),
  });
}

// NO server address is built into the app (spec/05 § Desktop first run). A
// shipped app learns which server it uses from the first run and remembers it;
// `pnpm dev` runs against the local vite SPA, or the server PATCH_DESKTOP_SERVER_URL names.
const DEV_SERVER_URL = 'http://localhost:5173/app/';
/** The SPA's base URL, once known. Set before any window is created. */
let SERVER_URL = process.env['PATCH_DESKTOP_SERVER_URL'] ?? (app.isPackaged ? '' : DEV_SERVER_URL);
/**
 * The server the app is connected to, when the window loads its screens from this app's own
 * copy rather than from that server (spec/05 § Desktop web bundle): where the app reaches it, and
 * its lasting address. Then SERVER_URL is the app's own address, `patch://app/app/`.
 */
let upstream: { origin: string; address: string } | null = null;
/** Downloads newer screens from the server; null when the app takes none (own server, dev run). */
let webBundleSync: WebBundleSync | null = null;
let webBundleStore: BundleStore | null = null;
/** The server the app talks to, whatever address the window's page has. */
const upstreamUrl = (): string => (upstream ? `${upstream.address}/app/` : SERVER_URL);
/** The first page the main window loads, when that is not SERVER_URL. */
let initialUrl: string | null = null;
/** The page a link asked for before the main window existed; first-run setup comes before it. */
let launchPath: string | null = null;
const ipc = createIpcRegistry(ipcMain);
/** What the first run started (the local server, a relay bridge), to stop at quit. */
let activeLaunch: { stop(): Promise<void>; mode?: 'local' | 'remote' | 'relay' } | null = null;
/** The setup window, kept on screen until the main window has drawn its first screen. */
let handoverSetup: BrowserWindow | null = null;

/** A second, isolated Patch for the synthetic meeting test; null in every normal run. */
const QUIET = quietInstanceFromEnv(process.env);
// The app's name comes from package.json (`@patch/desktop`), which showed in the
// macOS app menu ("About @patch/desktop"). Name it Patch, keeping the data folder
// the old name gave it so nothing saved is left behind.
{
  const dataDir = app.getPath('userData');
  app.setName(APP_NAME);
  app.setPath('userData', dataDir);
}
if (QUIET) {
  app.setPath('userData', QUIET.userDataDir);
  // The key store's entry goes by the app's name, so a quiet instance has its own.
  app.setName(`${APP_NAME} (quiet)`);
}

// A dead stdout (terminal/parent gone) must never throw in main.
ignoreStreamEpipe(process.stdout);
ignoreStreamEpipe(process.stderr);
survivesNetworkErrors(process, (line) => console.error(line));

// `Control+Space` collides with macOS "Select previous input source"; either can be another by env.
const { note: GLOBAL_HOTKEY, call: GLOBAL_CALL_HOTKEY } = globalHotkeys(process.env);

/**
 * Build a route URL under the SPA base path, preserving any query string
 * (e.g. the dev `?credential=JWT` bypass). Naive string concatenation onto a
 * `…/app/?credential=JWT` URL would corrupt the token — re-home the path and
 * carry the query separately.
 *
 * `routePath` may itself carry a query (e.g. `/chats/<id>?sidebar=hidden`,
 * spec/14 § New windows) — split it off before assigning to `pathname`,
 * whose setter percent-encodes a literal `?`, and merge it onto whatever
 * query SERVER_URL already carries rather than overwriting it.
 *
 * `routePath` is inconsistently rooted across call sites — `menubarUrl`/
 * `voiceOverlayUrl` pass a bare segment (`'menubar'`), while `openChildWindow`
 * always gets a leading-slash path from `lib/newWindow.ts` (`'/sidebar-window'`,
 * `'/chats/<id>?sidebar=hidden'`). `baseDir` already has no trailing slash, so
 * joining with a literal `/` when `path` ALSO starts with one produces a
 * double slash (`…/app//sidebar-window`) — react-router's `matchPath` does not
 * treat that as equivalent to the single-slash route, so NONE of AppShell's
 * `<Route>`s match and the window silently falls through to the full app
 * shell instead of the intended bare/standalone route (Todoist: "opening the
 * sidebar in external window ... instead of being an actual new window and
 * detaching it from the main window"). Strip any leading slash(es) off
 * `path` before joining so both calling conventions produce exactly one.
 */
function routeUrl(routePath: string): string {
  const u = new URL(SERVER_URL);
  const baseDir = u.pathname.replace(/\/$/, '');
  const [path, query] = routePath.split('?');
  u.pathname = `${baseDir}/${(path ?? '').replace(/^\/+/, '')}`;
  if (query) {
    for (const [k, v] of new URLSearchParams(query)) u.searchParams.set(k, v);
  }
  return u.toString();
}
function menubarUrl(): string {
  return routeUrl('menubar');
}
function voiceOverlayUrl(): string {
  return routeUrl('voice-overlay');
}

let mainWindow: BrowserWindow | null = null;
let trayPopover: BrowserWindow | null = null;

// Date.now() of the most recent popover hide (0 = never). The tray-click
// decision uses this to distinguish "user is reopening a long-closed popover"
// from "the blur fired by THIS same click just closed it" — see decideTrayClick
// / tray-toggle.ts for the macOS blur/click race this guards against.
let popoverHiddenAt = 0;
let voiceOverlay: BrowserWindow | null = null;
let tray: Tray | null = null;
/** The agent's browser, when a host on this host uses it (agent-browser.ts). */
let agentBrowser: AgentBrowser | null = null;

/** What a host starts to bring this app up: the .app bundle on a Mac, the binary elsewhere; none for a dev run. */
function appLaunchPath(): string | undefined {
  // An unpackaged run is a dev checkout whose path can vanish: never record it as how to start the app.
  if (!app.isPackaged) return undefined;
  if (process.platform === 'darwin') return join(process.execPath, '..', '..', '..');
  return process.execPath;
}

/** Ask `win`'s renderer to open `url` as a web tab (spec/14 § Links and web tabs). */
function openWebTab(win: BrowserWindow, url: string): void {
  const action = routeWindowOpen(url);
  if (action.kind === 'external') win.webContents.send('patch:open-web-tab', action.url);
}

/** Test-visible event log — lets vitest assert tray:click etc. */
export interface DesktopEvent {
  type:
    | 'tray:click'
    | 'tray:context-menu'
    | 'hotkey:voice:start'
    | 'hotkey:voice:end'
    | 'hotkey:voice:call'
    | 'notification:click'
    | 'incoming-call:raise'
    | 'window:hidden'
    | 'window:load-failure'
    | 'window:render-process-gone'
    | 'meeting:detection-off'
    | 'meeting:detection-restart'
    | 'meeting:detection-recovered'
    | 'meeting:detection-unsupported'
    | 'meeting:prompt-shown'
    | 'meeting:auto-ended'
    | 'notification:sound-error';
  ts: number;
  payload?: Record<string, unknown>;
}
const eventLog: DesktopEvent[] = [];
function logDesktopEvent(e: Omit<DesktopEvent, 'ts'>): void {
  eventLog.push({ ...e, ts: Date.now() });
  // Mirror to stdout so test harnesses can grep stdout if they prefer.

  console.log(`[desktop-event] ${JSON.stringify(e)}`);
}
export function getDesktopEventLog(): readonly DesktopEvent[] {
  return eventLog;
}

/** The module's singleton main window (test/smoke introspection). */
export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

/** The module's singleton voice-note overlay window (test/smoke introspection). */
export function getVoiceOverlay(): BrowserWindow | null {
  return voiceOverlay;
}

/** The module's singleton tray (test/smoke introspection). */
export function getTray(): Tray | null {
  return tray;
}

/** The module's singleton tray popover window (test/smoke introspection). */
export function getTrayPopover(): BrowserWindow | null {
  return trayPopover;
}

/**
 * Create the main window and assign it as the module singleton (test/smoke
 * helper — production assigns it in the whenReady bootstrap below). Lets a
 * real-Electron smoke exercise raiseMainWindow against the same window the
 * incoming-call IPC handler raises.
 */
export function ensureMainWindow(): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  return mainWindow;
}

/** Open a `patch://` link another app sent: in the main window, or in the one still to open. */
function openSystemLink(link: string): void {
  const path = systemLinkPath(link);
  if (path === null) {
    dialog.showErrorBox('Couldn’t open the link', `There is no screen at ${link.split(/[?#]/)[0]}`);
  } else if (mainWindow) {
    raiseMainWindow();
    sendWhenReady(mainWindow, 'patch:navigate', { path });
  } else {
    launchPath = path;
  }
}

/**
 * Create the voice-note overlay and assign it as the module singleton without
 * showing it (test/smoke helper). Lets a real-Electron smoke hook the overlay's
 * webContents.send BEFORE the global voice-note hotkey fires, so it can capture
 * the Manager-targeted IPC payload the same way the main window captures the
 * voice-call payload — proving the note chord targets Manager, not just that
 * the overlay appears.
 */
export function ensureVoiceOverlay(): BrowserWindow {
  if (!voiceOverlay || voiceOverlay.isDestroyed()) voiceOverlay = createVoiceOverlay();
  return voiceOverlay;
}

/**
 * Wire the shared link policy onto `win` (spec/14 § Links and web tabs). The renderer decides
 * what a click does (a plain click on an external link opens a web tab); this is what holds
 * behind it:
 *
 *   1. `window.open` / `<a target="_blank">` / a ⌘/Ctrl/Shift-click →
 *      setWindowOpenHandler → the USER's real browser. Chromium turns a modified
 *      click into a new-window request rather than a navigation.
 *   2. Any navigation of THIS webContents off the app's own origin (`will-navigate`) is
 *      refused, so the SPA can never be navigated away to a site.
 *   3. A `<webview>` (a web tab) is hardened before it attaches, and a popup from inside one
 *      goes back to the renderer as another web tab.
 *
 * Also wires the right-click context menu (Cut/Copy/Paste/Select All, plus
 * link actions when on a link). Applied to every Patch window — the main
 * window and any window opened via `openChildWindow` (spec/14 § New
 * windows) alike — so a link inside a detached chat or sidebar window
 * behaves identically to one in the main window.
 */
function attachWindowLinkPolicy(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    const action = routeWindowOpen(url);
    if (action.kind === 'external') void shell.openExternal(action.url);
    // Nothing may spawn a new Electron window THIS way: an external URL has
    // already gone to the real browser, a same-origin one belongs in this
    // window's router, and anything else is refused outright (NO FALLBACK).
    // Patch's own "open in new window" actions never go through here — they
    // use the dedicated `patch:window:open` IPC / `openChildWindow` below.
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (routeLink(url, SERVER_URL).kind !== 'spa') event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!guardWebview(webPreferences, params, AGENT_PROFILE_PARTITION)) event.preventDefault();
  });
  win.webContents.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      openWebTab(win, url);
      return { action: 'deny' };
    });
  });
  win.webContents.on('context-menu', (_event, params) => {
    void (async () => {
      // The app's own right-click menu (message actions, row menus: web ContextMenu, `.context-menu`).
      // It is already open by the time this event is handled, and the native menu popped on top of
      // it, so its Copy / Quote / Send items could not be reached.
      const pageOwnsMenu = await win.webContents
        .executeJavaScript(`!!document.querySelector('.context-menu')`)
        .catch(() => false);
      if (pageOwnsMenu) return;

      const template = buildContextMenuTemplate(params, {
        openExternal: (url) => void shell.openExternal(url),
        openInPatch: (url) => openWebTab(win, url),
        writeText: (text) =>
          void clipboard
            .writeText(text)
            .catch((err: unknown) => console.error('[patch] could not copy:', err)),
        copyImageAt: (x, y) => win.webContents.copyImageAt(x, y),
      });
      Menu.buildFromTemplate(template).popup({ window: win });
    })();
  });
}

// Windows opened via `openChildWindow` (spec/14 § New windows) — a chat or
// the sidebar detached into its own window. Tracked only so tests/smoke can
// introspect them; each is otherwise independent (own titlebar, closes
// normally, no `close`→`hide()` singleton behaviour like `mainWindow`).
const childWindows = new Set<BrowserWindow>();

/** Currently open child windows (test/smoke introspection). */
export function getChildWindows(): readonly BrowserWindow[] {
  return [...childWindows];
}

/**
 * Open `routePath` (an in-app SPA route, e.g. `/chats/<id>?sidebar=hidden`
 * or `/sidebar-window`) in a NEW, independent BrowserWindow — spec/14 §
 * New windows. Distinct from `createMainWindow`: this is never the
 * singleton `mainWindow`, closes like an ordinary window (no hide-on-close),
 * and there can be any number of them at once.
 *
 * `size` is what the caller asked for — the detached sidebar asks for a
 * sidebar's width (spec/14 § New windows). A chat window asks for nothing and
 * gets the ordinary document-sized window below.
 */
export function openChildWindow(routePath: string, size?: ChildWindowSize): BrowserWindow {
  const win = new BrowserWindow({
    width: size?.width ?? 900,
    height: size?.height ?? 700,
    title: 'Patch',
    show: true,
    // Same overlay title bar as the main window (see createMainWindow): a chat
    // or the sidebar detached into its own window is the same UI, and a native
    // bar on it would be exactly the "patch top bar" being removed.
    ...documentWindowChrome(),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      // See createMainWindow for why this must be false.
      backgroundThrottling: false,
    },
  });
  ipc.admit(win.webContents, 'app', SERVER_URL);
  void win.loadURL(routeUrl(routePath));
  attachWindowLinkPolicy(win);
  childWindows.add(win);
  win.on('closed', () => childWindows.delete(win));
  return win;
}

// Main-window placement (spec/05 § Window placement). Saved on move/resize
// (debounced), hide and quit; read once at creation.
const WINDOW_BOUNDS_FILE = (): string => join(app.getPath('userData'), 'window-bounds.json');

function attachedDisplays(): DisplayInfo[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen
    .getAllDisplays()
    .map((d) => ({ id: d.id, workArea: d.workArea }))
    .sort((a, b) => Number(b.id === primaryId) - Number(a.id === primaryId));
}

function saveWindowBounds(win: BrowserWindow): void {
  if (win.isDestroyed() || win.isMinimized()) return;
  const maximized = win.isMaximized() || win.isFullScreen();
  // Normal bounds, so un-maximising later returns to the size the user chose.
  const b = win.getNormalBounds();
  const displayId = screen.getDisplayMatching(win.getBounds()).id;
  try {
    writeFileSync(WINDOW_BOUNDS_FILE(), JSON.stringify({ ...b, displayId, maximized }));
  } catch (err) {
    console.error('[window] failed to persist bounds', err);
  }
}

/** Where the main window opens; the setup window opens in the same place, so the hand-over does not jump. */
function mainWindowPlacement(): ReturnType<typeof resolvePlacement> {
  return resolvePlacement(
    parseSavedPlacement(
      existsSync(WINDOW_BOUNDS_FILE()) ? readFileSync(WINDOW_BOUNDS_FILE(), 'utf8') : undefined,
    ),
    attachedDisplays(),
    { width: 1200, height: 800 },
  );
}

export function createMainWindow(): BrowserWindow {
  const placement = mainWindowPlacement();
  const win = new BrowserWindow({
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
    title: 'Patch',
    // Opened at login to keep agents and the phone connection running, the app
    // starts in the menu bar rather than putting a window in front of the user.
    show: !QUIET && !openedAtLogin() && !(handoverSetup && !handoverSetup.isDestroyed()),
    // No native title bar — the SPA runs to the window's top edge and the
    // traffic lights float over its top-left (spec/05 § Window chrome; the user,
    // App Updates: "clean at top, no patch top bar"). The renderer reserves
    // the strip they land in; see `--overlay-titlebar-inset` in packages/web/src/styles/shell/window-chrome.css.
    ...documentWindowChrome(),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      // Group 19: explicit CSP relax — the renderer is the same web SPA
      // bundle Caddy serves; in dev we additionally need to talk to
      // localhost:3000 (server) and any audio WSS the host exposes.
      //
      // Electron's default (true) throttles this renderer's timers once the
      // window is hidden or unfocused — which is its NORMAL state, since
      // Cmd+W hides rather than closes and day-to-day use goes through the
      // tray popover instead. That throttling delayed the WS reconnect
      // backoff (api/ws.ts) that drives liveUpdate.ts's auto-reload after a
      // deploy, so a hidden main window could sit on a stale bundle
      // indefinitely and need a manual Cmd+R. Off, so a deploy reloads this
      // window whether or not it's the one currently in front — and so a call
      // keeps its audio flowing with the window hidden or minimised (spec/07
      // § A call keeps going in the background).
      backgroundThrottling: false,
    },
  });
  if (placement.maximized) win.maximize();
  let boundsTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleBoundsSave = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => saveWindowBounds(win), 300);
  };
  win.on('move', scheduleBoundsSave);
  win.on('resize', scheduleBoundsSave);
  win.on('close', () => saveWindowBounds(win));
  const handover = handoverSetup && !handoverSetup.isDestroyed() ? handoverSetup : null;
  handoverSetup = null;
  if (handover) {
    // Show the main window only once the page has put something on screen, then
    // drop the setup window under it.
    let handed = false;
    const hand = (): void => {
      if (handed) return;
      handed = true;
      void waitForFirstScreen(win)
        .catch((err) => console.error('[patch] the first screen was slow to draw:', err))
        .then(() => {
          if (win.isDestroyed()) return;
          win.show();
          if (!handover.isDestroyed()) handover.destroy();
        });
    };
    win.webContents.once('did-finish-load', hand);
    // A page that failed to load still hands over, to the diagnostic page.
    win.webContents.once('did-fail-load', hand);
  }
  ipc.admit(win.webContents, 'app', SERVER_URL);
  void win.loadURL(initialUrl ?? SERVER_URL);
  initialUrl = null;
  attachLoadRetry(win, SERVER_URL);

  // Cmd+W hides; Cmd+Q quits. Tray + hotkey stay alive while hidden.
  // Anything that means to genuinely end the process must set `app.isQuitting`
  // FIRST or this guard swallows it — that is what broke "restart to install"
  // (quitAndInstall closes all windows, then quits). See quitAndInstallNow.
  win.on('close', (e) => {
    if (!(app as unknown as { isQuitting?: boolean }).isQuitting) {
      e.preventDefault();
      win.hide();
      logDesktopEvent({ type: 'window:hidden' });
    }
  });

  attachWindowLinkPolicy(win);

  // A window on screen rings a timer from the page, so the shell's own timer
  // sound stops the moment it comes forward: one ring is never heard twice.
  win.on('show', silenceTimerSounds);
  win.on('focus', silenceTimerSounds);

  // Register as THE singleton main window. Without this, getMainWindow()
  // stays null after a direct createMainWindow() call, and every guarded site
  // (`if (!mainWindow) mainWindow = createMainWindow()` — notification click,
  // ⌃⇧Space call, raiseMainWindow, tray "Open Patch") would spawn a SECOND,
  // orphaned main window. The factory owns the invariant so callers can't drift.
  mainWindow = win;
  return win;
}

/** Resolves once the page's root element has content; rejects after 10s. */
async function waitForFirstScreen(win: BrowserWindow): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (win.isDestroyed()) return;
    const drawn = await win.webContents.executeJavaScript(
      "(document.getElementById('root')?.childElementCount ?? 0) > 0",
    );
    if (drawn === true) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the page had drawn nothing after 10s');
}

/** Tray popover — small frameless window anchored to the tray icon. */
function createTrayPopover(): BrowserWindow {
  const win = new BrowserWindow({
    width: 360,
    height: 480,
    show: false,
    frame: false,
    fullscreenable: false,
    resizable: false,
    skipTaskbar: true,
    movable: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // See createMainWindow for why this must be false.
      backgroundThrottling: false,
    },
  });
  // Group 20 fix-2: SPA uses BrowserRouter (not hash); load the path
  // directly. The server's catch-all for /app/* returns index.html so
  // deep-links work.
  ipc.admit(win.webContents, 'app', SERVER_URL);
  void win.loadURL(menubarUrl());
  // Group 20 fix DX-10: 200ms grace period — only hide if no Patch window
  // grabbed focus during that window. This stops transient blur events
  // (e.g. a child menu opening) from killing the popover instantly. Hiding
  // routes through hideTrayPopover so the renderer's heartbeat is told to stop
  // (spec/05 — see sendPopoverVisibility).
  let blurTimer: NodeJS.Timeout | null = null;
  win.on('blur', () => {
    if (win.webContents.isDevToolsOpened()) return;
    if (blurTimer) clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      // If another Patch window is now focused, don't hide.
      const focused = BrowserWindow.getFocusedWindow();
      if (focused && focused !== win) return;
      hideTrayPopover();
    }, 200);
  });
  win.on('focus', () => {
    if (blurTimer) {
      clearTimeout(blurTimer);
      blurTimer = null;
    }
  });
  return win;
}

/**
 * Tell the popover renderer whether the dropdown is visible, so it starts/stops
 * its `surface.heartbeat` (spec/05 — beats only while open).
 *
 * This is sent from the imperative show/hide CALL SITES rather than
 * `win.on('show'/'hide')` because those BrowserWindow events are unreliable on
 * macOS: `win.hide()` genuinely hides the window (isVisible() → false) yet the
 * 'hide' event frequently never fires, so an event-driven gate would leave the
 * heartbeat running after the dropdown closes. Electron's `hide()` also does
 * NOT fire the renderer's own `visibilitychange`, so the renderer can't infer
 * it either — main must say so explicitly.
 */
function sendPopoverVisibility(visible: boolean): void {
  if (!trayPopover || trayPopover.isDestroyed()) return;
  trayPopover.webContents.send('patch:menubar-visibility', { visible });
}

function hideTrayPopover(): void {
  if (!trayPopover || trayPopover.isDestroyed()) return;
  trayPopover.hide();
  popoverHiddenAt = Date.now();
  sendPopoverVisibility(false);
}

function showTrayPopover(): void {
  if (!trayPopover) trayPopover = createTrayPopover();
  if (!tray) return;
  const trayBounds = tray.getBounds();
  const winBounds = trayPopover.getBounds();
  const x = Math.round(trayBounds.x + trayBounds.width / 2 - winBounds.width / 2);
  const y = Math.round(trayBounds.y + trayBounds.height + 4);
  trayPopover.setPosition(x, y, false);
  trayPopover.show();
  trayPopover.focus();
  sendPopoverVisibility(true);
}

/**
 * A document window's chrome on this platform. On Linux the window also names
 * its icon: the taskbar shows Electron's own otherwise, since an AppImage that
 * was never integrated into the desktop has no .desktop file to take it from.
 */
function documentWindowChrome(): ReturnType<typeof windowChrome> & {
  icon?: string;
  backgroundColor: string;
} {
  return {
    ...windowChrome(process.platform),
    // The colour behind the page until it paints, matching `--bg-app`, so a window is never black.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191817' : '#f2f0ea',
    ...(process.platform === 'linux' ? { icon: join(__dirname, '..', 'build', 'icon.png') } : {}),
  };
}

let notificationsMasterInstance: NotificationsMaster | null = null;
/** The per-device master switch, loaded on first use (userData is known by then). */
function notificationsMaster(): NotificationsMaster {
  if (!notificationsMasterInstance) {
    notificationsMasterInstance = new NotificationsMaster(
      join(app.getPath('userData'), 'notifications.json'),
    );
    notificationsMasterInstance.onChange((off) => {
      if (off) silenceTimerSounds();
      refreshTrayMenu();
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('patch:notifications-off:changed', off);
      }
    });
  }
  return notificationsMasterInstance;
}

/** The call each window holds, for the menu bar (tray-call.ts). */
const trayCalls = new TrayCalls();
/** Windows whose going away is already set to clear their call. */
const trayCallWatched = new Set<number>();

/** The window holding the call the tray shows, raised; or End sent to it. */
function trayCallActions(windowId: number): { show: () => void; end: () => void } {
  const contents = (): Electron.WebContents | undefined =>
    webContents.fromId(windowId) ?? undefined;
  return {
    show: () => {
      const c = contents();
      const win = c ? BrowserWindow.fromWebContents(c) : null;
      if (!win) throw new Error('the window holding the call is gone');
      win.show();
      win.focus();
    },
    end: () => {
      const c = contents();
      if (!c) throw new Error('the window holding the call is gone');
      c.send('patch:end-call');
    },
  };
}

/** Show the call (or its absence) in the menu bar: the title, the tooltip and the menu. */
function refreshTrayCall(): void {
  if (!tray) return;
  const live = trayCalls.current();
  const call = live?.call ?? null;
  if (process.platform === 'darwin') tray.setTitle(trayTitle(call));
  tray.setToolTip(trayToolTip(call));
  refreshTrayMenu();
}

function trayMenu(): Menu {
  const live = trayCalls.current();
  return Menu.buildFromTemplate([
    ...(live ? trayCallMenuItems(live.call, trayCallActions(live.windowId)) : []),
    {
      label: 'Open Patch',
      click: () => {
        if (!mainWindow) mainWindow = createMainWindow();
        mainWindow.show();
        mainWindow.focus();
      },
    },
    {
      // spec/11 § Version reporting — one click to "what am I running, and is
      // anything stale?". Worth a top-level entry: the answer used to be
      // unobtainable from inside the app at all.
      label: 'Version & updates…',
      click: () => {
        if (!mainWindow) mainWindow = createMainWindow();
        mainWindow.show();
        mainWindow.focus();
        sendWhenReady(mainWindow, 'patch:navigate', { path: '/settings' });
      },
    },
    {
      label: 'Notifications',
      type: 'checkbox',
      checked: !notificationsMaster().isOff(),
      click: (item) => notificationsMaster().set(!item.checked),
    },
    { type: 'separator' },
    {
      label: 'Quit Patch',
      click: quitApp,
    },
  ]);
}

/**
 * The tray image for idle or working. Idle keeps the template "p" (mac tints it
 * to the menu bar) / the app icon (Linux). Working is the orange "p" as a plain
 * coloured image on both — a template image would be recoloured and lose the
 * orange. NO FALLBACK: a missing asset throws.
 */
function trayImage(working: boolean): Electron.NativeImage {
  const darwin = process.platform === 'darwin';
  const file = working ? 'trayIconWorking.png' : darwin ? 'trayIconTemplate.png' : 'icon.png';
  const candidate = join(__dirname, '..', 'build', file);
  const loaded = nativeImage.createFromPath(candidate);
  if (loaded.isEmpty()) {
    throw new Error(`tray icon missing or unreadable: ${candidate}`);
  }
  // Linux panels do not tint a template image, and a black glyph vanishes on
  // the dark panels most desktops use, so there idle shows the app icon.
  const icon = !darwin && !working ? loaded.resize({ width: 32, height: 32 }) : loaded;
  icon.setTemplateImage(darwin && !working);
  return icon;
}

/** Swap the tray between its idle and orange "an agent is working" image. */
export function setTrayWorking(working: boolean): void {
  if (!tray) return;
  tray.setImage(trayImage(working));
}

function createTray(): Tray {
  const icon = trayImage(false);
  const darwin = process.platform === 'darwin';
  const t = new Tray(icon);
  t.setToolTip('Patch');
  if (!darwin) {
    // A Linux tray (StatusNotifierItem/AppIndicator) does not report clicks to
    // the app: the panel opens the icon's menu itself. Give it the menu, and the
    // popover is reached from the main window instead.
    t.setContextMenu(trayMenu());
    return t;
  }
  t.on('click', () => {
    logDesktopEvent({ type: 'tray:click' });
    // While a call is live the click opens the call's menu (Show call, End
    // call), so a call in a hidden window is one click from ending.
    if (trayCalls.current() !== null) {
      hideTrayPopover();
      t.popUpContextMenu(trayMenu());
      return;
    }
    // Route through decideTrayClick so a second click always CLOSES the popover
    // and never re-opens it via the blur/click race (patch/todo.md, tray-toggle.ts).
    const action = decideTrayClick({
      visible: !!trayPopover?.isVisible(),
      hiddenAt: popoverHiddenAt,
      now: Date.now(),
    });
    if (action === 'hide') {
      hideTrayPopover();
    } else if (action === 'show') {
      showTrayPopover();
    }
    // 'noop' → the blur from this same click already closed it; stay closed.
  });
  t.on('right-click', () => {
    logDesktopEvent({ type: 'tray:context-menu' });
    t.popUpContextMenu(trayMenu());
  });
  return t;
}

/** Whether this app was started at login (spec/05 § Keep running). */
function openedAtLogin(): boolean {
  if (process.platform === 'darwin') return app.getLoginItemSettings().wasOpenedAtLogin === true;
  // A Linux autostart entry says so on the command line (keep-running.ts).
  return process.argv.includes(OPENED_AT_LOGIN_ARG);
}

/**
 * Rebuild the tray menu after something it shows changes. A Linux tray holds
 * the menu it was given rather than asking for one on each click, so its
 * checkboxes would otherwise go on showing the old choice.
 */
function refreshTrayMenu(): void {
  if (tray && process.platform !== 'darwin') tray.setContextMenu(trayMenu());
}

/** The host process this computer runs, via its launchd or systemd service. */
function localHostProcess(): ReturnType<typeof hostProcess> {
  return hostProcess({ home: app.getPath('home'), uid: process.getuid?.() ?? 0 });
}

/**
 * After the server is up: start the host on this computer if Quit or Turn off
 * left it stopped, and if it is running but does not answer within a few
 * seconds, kill it and start a fresh one. Not awaited: the window opens
 * meanwhile, and the offline banner carries a Restart host button if this fails.
 */
function ensureLocalHost(credential: string, origin: string): void {
  if (!localHostStatus(app.getPath('home')).installed) return;
  void ensureHostAnswering({
    process: localHostProcess(),
    answering: async () => {
      try {
        const res = await fetch(`${origin}/api/daemon/healthz`, {
          headers: { authorization: `Bearer ${credential}` },
          signal: AbortSignal.timeout(1500),
        });
        return res.status === 200;
      } catch {
        return false;
      }
    },
  }).then(
    (how) => console.log(`[patch] local host: ${how}`),
    (err: unknown) =>
      console.error(
        '[patch] local host: could not bring it up',
        err instanceof Error ? err.message : err,
      ),
  );
}

function quitApp(): void {
  (app as unknown as { isQuitting: boolean }).isQuitting = true;
  app.quit();
}

/** What this computer's OS holds about starting Patch at login (spec/05 § Keep running). */
function openAtLoginHost(): OpenAtLoginHost {
  const userData = app.getPath('userData');
  if (QUIET) {
    return {
      unavailable: 'A test instance never registers itself as a login item',
      registered: () => false,
      set: () => undefined,
    };
  }
  if (process.platform === 'linux') {
    const appImage = process.env['APPIMAGE'];
    const autostart = join(
      process.env['XDG_CONFIG_HOME'] ?? join(app.getPath('home'), '.config'),
      'autostart',
      'patch.desktop',
    );
    return {
      unavailable:
        appImage === undefined
          ? 'Patch cannot open at login here: it was not started from its AppImage'
          : null,
      registered: () => existsSync(autostart),
      set: (on) => setLinuxAutostart(autostart, appImage as string, on),
    };
  }
  if (process.platform === 'darwin') {
    const bundlePath = join(process.execPath, '..', '..', '..');
    return {
      unavailable: macLoginItemBlocker(bundlePath),
      registered: () => app.getLoginItemSettings().openAtLogin,
      set: (on) =>
        applyMacLoginItem(on, {
          bundlePath,
          recordFile: join(userData, 'login-item.json'),
          registered: () => app.getLoginItemSettings().openAtLogin,
          register: () => app.setLoginItemSettings({ openAtLogin: true }),
          unregister: () => app.setLoginItemSettings({ openAtLogin: false }),
          warn: (m) => console.error(`[patch] login item: ${m}`),
          info: (m) => console.log(`[patch] login item: ${m}`),
        }),
    };
  }
  return {
    unavailable: null,
    registered: () => app.getLoginItemSettings().openAtLogin,
    set: (on) => app.setLoginItemSettings({ openAtLogin: on }),
  };
}

function createVoiceOverlay(): BrowserWindow {
  const win = new BrowserWindow({
    width: 360,
    height: 120,
    show: false,
    frame: false,
    alwaysOnTop: true,
    fullscreenable: false,
    resizable: false,
    skipTaskbar: true,
    transparent: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // See createMainWindow for why this must be false.
      backgroundThrottling: false,
    },
  });
  ipc.admit(win.webContents, 'app', SERVER_URL);
  void win.loadURL(voiceOverlayUrl());
  return win;
}

/**
 * Make sure the window never shows nothing (spec/12 § Connection diagnostics
 * screen; see `load-diagnostic.ts`). The shell IS the SPA, so a failed
 * document load, a server error page, a document that never mounts the app and
 * a dead renderer are all failures the SPA cannot heal or report. Each puts the
 * diagnostic page up at once; the page counts down and loads the app again.
 *
 * The attempt count resets only when the app is seen mounted, so a server that
 * answers every load with an error walks the ladder rather than restarting it.
 */
function attachLoadRetry(win: BrowserWindow, url: string): void {
  let attempt = 0;
  const showDiagnostic = (failure: LoadFailure): void => {
    if (win.isDestroyed()) return;
    attempt += 1;
    const delay = retryDelay(attempt);
    logDesktopEvent({ type: 'window:load-failure', payload: { url, failure, attempt, delay } });
    const now = Date.now();
    const page = diagnosticPage({
      url,
      shellVersion: app.getVersion(),
      failure,
      attempt,
      retryAt: now + delay,
      now,
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  };
  win.webContents.on('did-finish-load', () => {
    if (isDiagnosticPage(win.webContents.getURL())) return;
    setTimeout(() => {
      if (win.isDestroyed() || isDiagnosticPage(win.webContents.getURL())) return;
      void win.webContents
        .executeJavaScript(MOUNT_PROBE)
        .then((mounted: boolean) => {
          if (mounted) attempt = 0;
          else showDiagnostic({ kind: 'unmounted' });
        })
        .catch((e: unknown) => {
          logDesktopEvent({ type: 'window:load-failure', payload: { url, probeError: String(e) } });
        });
    }, MOUNT_DEADLINE_MS).unref?.();
  });
  // An error status on the document is a successful load as far as Chromium is
  // concerned, so it never reaches `did-fail-load`.
  win.webContents.on('did-navigate', (_event, navigatedTo, httpResponseCode) => {
    if (isDiagnosticPage(navigatedTo) || !isServerError(httpResponseCode)) return;
    showDiagnostic({ kind: 'http', status: httpResponseCode });
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!shouldRetryLoad(errorCode, isMainFrame)) return;
    showDiagnostic({ kind: 'load', errorCode, errorDescription });
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    // 'clean-exit' is `webContents.forcefullyCrashRenderer()` or an intentional exit.
    if (details.reason === 'clean-exit') return;
    showDiagnostic({ kind: 'crashed', reason: details.reason });
  });
}

/**
 * Send a main→renderer IPC, deferring until the page has finished loading if
 * it's still in flight. A freshly created BrowserWindow's `loadURL` is async,
 * so a synchronous `webContents.send` right after creation races the load and
 * Electron DROPS renderer-bound IPC that arrives before the renderer registers
 * its listeners. The voice-note overlay is GUARANTEED cold on the first ⌃Space
 * press (lazily created), so without this the first voice note opens the
 * overlay but never starts recording. NO FALLBACK: we don't swallow the send,
 * we delay it to the exact moment the renderer is ready.
 */
function sendWhenReady(win: BrowserWindow, channel: string, payload: unknown): void {
  const wc = win.webContents;
  if (wc.isLoading()) {
    wc.once('did-finish-load', () => {
      if (!win.isDestroyed()) wc.send(channel, payload);
    });
  } else {
    wc.send(channel, payload);
  }
}

// ---- Meeting mode: system audio + noticing a call -----------------------------
// The renderer hears "everyone else" through `patch-audio tap` (a Core Audio tap:
// no screen picker), and is told when a calling app opens or closes the mic so it
// can offer to start or end a meeting. See meeting-audio.ts.

const systemAudio = new SystemAudio(() =>
  helperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, devDir: __dirname }),
);
let stopMicWatch: (() => void) | null = null;
/** Held while shown: an unreferenced Notification can be collected before it is clicked. */
const meetingToasts = new Set<Notification>();

function showMeetingToast(phase: 'started', appName: string): void {
  logDesktopEvent({ type: 'meeting:prompt-shown', payload: { phase, app: appName } });
  if (QUIET || notificationsMaster().isOff()) return;
  const n = new Notification({
    title: `Meeting started — ${appName}`,
    body: 'Click to start a Patch meeting',
    silent: true,
  });
  playToastSound('normal');
  n.on('click', () => {
    logDesktopEvent({ type: 'notification:click', payload: { kind: `meeting-${phase}` } });
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
    mainWindow.show();
    mainWindow.focus();
    sendWhenReady(mainWindow, 'patch:meeting-signal', { phase, app: appName });
  });
  meetingToasts.add(n);
  n.on('close', () => meetingToasts.delete(n));
  n.show();
}

/** The call is over: end the meeting Patch is capturing, no click needed. The
 *  renderer's `ended` handler stops capture and tells the host. */
function endMeetingForCall(appName: string): void {
  if (!systemAudio.running) return;
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  sendWhenReady(mainWindow, 'patch:meeting-signal', { phase: 'ended', app: appName });
  logDesktopEvent({ type: 'meeting:auto-ended', payload: { app: appName } });
  if (QUIET || notificationsMaster().isOff()) return;
  new Notification({ title: `Meeting ended — ${appName}`, body: 'Patch ended the meeting' }).show();
}

/** NO FALLBACK: detection that cannot run is logged loudly, once, instead of going quiet.
 *  It is background work Tom did not trigger, so it is not toasted at him. */
function startMeetingDetection(): void {
  // The helper is a Core Audio tap (native/patch-audio): there is no build of it
  // for any other platform, so the feature does not exist there. Not a fault to
  // banner about ("detection is off… retrying" on every launch would be false).
  if (process.platform !== 'darwin') {
    logMeetingDetection('meeting:detection-unsupported', { platform: process.platform });
    return;
  }
  const detector = new MeetingDetector({
    // A meeting Patch is already capturing needs no prompt to start; the end
    // prompt only matters while it is.
    started: (appName) => {
      if (!systemAudio.running) showMeetingToast('started', appName);
    },
    ended: (appName) => endMeetingForCall(appName),
  });
  try {
    const binary = helperPath({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      devDir: __dirname,
    });
    stopMicWatch = superviseMicWatch(binary, {
      onProcesses: (processes) =>
        // Patch's own helper processes also open the mic (voice notes, the meeting).
        detector.update(callingAppsIn(processes, APP_BUNDLE_ID), Date.now()),
      onRestart: (message, failures, retryInMs) => {
        logMeetingDetection('meeting:detection-restart', { message, failures, retryInMs });
        if (failures >= DETECTION_OFF_AFTER_FAILURES) reportMeetingDetectionOff(message);
      },
      onRecovered: () => {
        logMeetingDetection('meeting:detection-recovered', {});
        setMeetingDetectionState({ off: false, message: null });
      },
    });
    setInterval(() => detector.tick(Date.now()), 1000).unref();
  } catch (err) {
    reportMeetingDetectionOff((err as Error).message);
  }
}

/** Consecutive watcher failures before detection is declared off in the app. */
const DETECTION_OFF_AFTER_FAILURES = 3;

const MEETING_DETECTION_LOG = (): string => join(app.getPath('userData'), 'meeting-detection.log');

/** Detection events survive on disk: the in-memory log and console are gone by the time anyone asks. */
function logMeetingDetection(type: DesktopEvent['type'], payload: Record<string, unknown>): void {
  logDesktopEvent({ type, payload });
  try {
    appendFileSync(
      MEETING_DETECTION_LOG(),
      `${JSON.stringify({ at: new Date().toISOString(), type, ...payload })}\n`,
    );
  } catch (err) {
    console.error(`Could not write ${MEETING_DETECTION_LOG()}: ${(err as Error).message}`);
  }
}

export interface MeetingDetectionState {
  off: boolean;
  message: string | null;
}
let meetingDetectionState: MeetingDetectionState = { off: false, message: null };

function setMeetingDetectionState(next: MeetingDetectionState): void {
  meetingDetectionState = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('patch:meeting-detection', next);
  }
}

function reportMeetingDetectionOff(message: string): void {
  logMeetingDetection('meeting:detection-off', { message });
  console.error(`Meeting detection is off: ${message}`);
  setMeetingDetectionState({ off: true, message });
}

/**
 * The exact effect the OS fires on the ⌃Space global keypress: open (or
 * toggle) the Manager voice-note overlay. Exported as a named function so a
 * real-Electron smoke can drive the SAME code path the OS dispatches — there
 * is no public `globalShortcut.trigger`, so testing the genuine binding means
 * registering this exact reference and invoking it.
 *
 * spec/14: press-and-hold opens the overlay; tap toggles Superwhisper-style.
 */
export function onGlobalVoiceNoteHotkey(): void {
  logDesktopEvent({ type: 'hotkey:voice:start' });
  if (!voiceOverlay || voiceOverlay.isDestroyed()) voiceOverlay = createVoiceOverlay();
  if (voiceOverlay.isVisible()) {
    voiceOverlay.hide();
    logDesktopEvent({ type: 'hotkey:voice:end' });
  } else {
    voiceOverlay.show();
    voiceOverlay.focus();
    sendWhenReady(voiceOverlay, 'patch:start-voice-note', { thread: 'manager' });
  }
}

/**
 * The effect the OS fires on the ⌃⇧Space global keypress: raise the main
 * window and open a Manager voice CALL (spec/14). Exported for the same
 * real-binding smoke reason as {@link onGlobalVoiceNoteHotkey}.
 */
export function onGlobalVoiceCallHotkey(): void {
  logDesktopEvent({ type: 'hotkey:voice:call' });
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  mainWindow.show();
  mainWindow.focus();
  sendWhenReady(mainWindow, 'patch:start-voice-call', { thread: 'manager' });
}

function registerGlobalHotkeys(): void {
  // ⌃ Space — voice note to Manager. globalShortcut binds OS-wide (Carbon
  // RegisterEventHotKey) so it fires regardless of which app is focused.
  const ok = globalShortcut.register(GLOBAL_HOTKEY, onGlobalVoiceNoteHotkey);
  if (!ok) {
    // NO FALLBACK: another app owns the hotkey. Surface loudly. The user
    // can override the default via PATCH_GLOBAL_HOTKEY (group 20 fix DX-11).
    throw new Error(
      `failed to register global shortcut ${GLOBAL_HOTKEY} ` +
        `(set PATCH_GLOBAL_HOTKEY=… to pick a different combination)`,
    );
  }

  // ⌃⇧Space — voice CALL with Manager (spec/14).
  const callOk = globalShortcut.register(GLOBAL_CALL_HOTKEY, onGlobalVoiceCallHotkey);
  if (!callOk) {
    throw new Error(
      `failed to register global shortcut ${GLOBAL_CALL_HOTKEY} ` +
        `(set PATCH_GLOBAL_CALL_HOTKEY=… to pick a different combination)`,
    );
  }
}

/**
 * Native macOS notifications. The renderer can either ask main to show a
 * toast (via IPC `patch:notify`) or main can show one directly when an
 * upstream `notify { channel: 'desktop' }` event arrives via the WS — the
 * SPA proxies those through the preload bridge.
 */
let lastNotification: Notification | null = null;

/**
 * Play one of Patch's notification sounds (build/sounds) from the main process.
 * A sound that cannot play is logged as `notification:sound-error`, never
 * swapped for another. Returns the player, so a ringing timer can be silenced.
 */
function playToastSound(name: ToastSoundName): ChildProcess | undefined {
  try {
    const file = soundFile(name, {
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      devDir: __dirname,
    });
    const { cmd, args } = soundPlayer(process.platform, file);
    const player = spawn(cmd, args, { stdio: 'ignore' });
    player.on('error', (err) =>
      logDesktopEvent({
        type: 'notification:sound-error',
        payload: { sound: name, error: err.message },
      }),
    );
    return player;
  } catch (err) {
    logDesktopEvent({
      type: 'notification:sound-error',
      payload: { sound: name, error: (err as Error).message },
    });
    return undefined;
  }
}
const liveToasts = new Set<Notification>();

/** The most recently shown native notification (test/smoke introspection). */
export function getLastNotification(): Notification | null {
  return lastNotification;
}

/**
 * Notification actions (spec/09 § Notification actions). Reply/Approve-Deny/
 * question-option/quickReply taps on the toast are decided here
 * (`notificationActions.ts`), then handed to the renderer — which owns the
 * live WS connection and the guaranteed-delivery trackers — over
 * `patch:notification-send`, keyed by a `requestId` this map resolves when
 * the renderer answers back on `patch:notification-send-result`.
 */
const pendingNotificationSends = new Map<string, (ok: boolean) => void>();
let notificationSendCounter = 0;

function showNativeNotification(opts: {
  title: string;
  body: string;
  chatId?: string;
  cardId?: string;
  hostId?: string;
  priority?: NotifyPriority;
  kind?: 'message' | 'call' | 'batch' | 'ask' | 'sign-in' | 'host-health' | 'signin-request';
  actions?: NotifyActionsPayload;
  /** Set when this toast IS a "Not sent — tap to retry" state: a click retries the same thing instead of opening the chat. */
  retry?: { chatId: string; actions?: NotifyActionsPayload; index?: number; replyText?: string };
}): void {
  // The master switch is off: raise nothing (the renderer's bell still has it).
  if (notificationsMaster().isOff()) return;
  const extras = buildNotificationExtras(opts.actions, process.platform);
  // Every toast is silent: Patch plays its own sound beside it (spec/09 §
  // Notification sounds), heard even when Notification Centre mutes the toast.
  const n = new Notification({
    title: opts.title,
    body: opts.body,
    silent: true,
    ...extras,
  });
  const sound = toastSound(opts.priority, opts.kind);
  if (sound) playToastSound(sound);
  n.on('click', () => {
    logDesktopEvent({
      type: 'notification:click',
      payload: { chatId: opts.chatId, kind: opts.kind },
    });
    if (opts.retry) {
      dispatchNotificationAction({
        title: opts.title,
        chatId: opts.retry.chatId,
        actions: opts.retry.actions,
        index: opts.retry.index,
        replyText: opts.retry.replyText,
      });
      return;
    }
    if (!mainWindow) mainWindow = createMainWindow();
    mainWindow.show();
    mainWindow.focus();
    // spec/09 § Batch check-in — lands on the batch view, never a chat; the
    // renderer's `useDesktopNavigation` special-cases this path.
    const path = notificationClickPath(opts.kind, opts.chatId, opts.hostId, opts.cardId);
    if (path) sendWhenReady(mainWindow, 'patch:navigate', { path });
  });
  if (opts.actions) {
    n.on('reply', (_e: unknown, replyText: string) => {
      dispatchNotificationAction({
        title: opts.title,
        chatId: opts.chatId,
        actions: opts.actions,
        replyText,
      });
    });
    n.on('action', (_e: unknown, index: number) => {
      dispatchNotificationAction({
        title: opts.title,
        chatId: opts.chatId,
        actions: opts.actions,
        index,
      });
    });
  }
  lastNotification = n;
  // Hold every shown toast until it is clicked or closed: an unreferenced
  // Notification can be garbage-collected, and a click on a collected toast
  // (any but the latest) is dropped, leaving the window on whatever chat was
  // already open instead of navigating.
  liveToasts.add(n);
  const release = () => liveToasts.delete(n);
  n.on('click', release);
  n.on('close', release);
  n.show();
}

/**
 * A ringing timer with the window hidden (spec/16 § Timers and alarms): the
 * page's own timers are throttled there, so the ring is raised from here as a
 * native notification with the timer sound and a Stop button (macOS), raised
 * again every few seconds until the timer stops. The timer's file rings for
 * about as long as the gap, so the alarm sounds the whole time; stopping the
 * timer stops the sound. The renderer forwards every
 * `timers.changed` (`patch:timers`); Stop goes back to it (`patch:timer-stop`)
 * because it owns the credential to cancel the timer on the server.
 */
const timerToasts = new Map<string, Notification>();
const timerSounds = new TimerSounds();
/** Stop every timer sound the shell is playing (window forward, notifications off, quitting). */
function silenceTimerSounds(): void {
  timerSounds.silenceAll();
}
const timerRinger = new TimerRinger({
  windowVisible: () =>
    mainWindow !== null &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized(),
  show: ({ id, title, body }) => {
    timerSounds.silence(id);
    if (notificationsMaster().isOff()) return;
    timerToasts.get(id)?.close();
    const n = new Notification({
      title,
      body,
      silent: true,
      ...(process.platform === 'darwin'
        ? { actions: [{ type: 'button' as const, text: 'Stop' }] }
        : {}),
    });
    n.on('click', () => {
      if (!mainWindow) mainWindow = createMainWindow();
      mainWindow.show();
      mainWindow.focus();
    });
    n.on('action', (_e: unknown, index: number) => {
      if (index !== 0) return;
      if (!mainWindow) mainWindow = createMainWindow();
      sendWhenReady(mainWindow, 'patch:timer-stop', { timerId: id });
    });
    timerToasts.set(id, n);
    n.show();
    timerSounds.play(id, () => playToastSound('timer'));
  },
  withdraw: (id) => {
    timerSounds.silence(id);
    timerToasts.get(id)?.close();
    timerToasts.delete(id);
  },
  repeatMs: RING_REPEAT_MS,
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
});

/**
 * A Reply/Approve/Deny/option/quickReply tap decided to mean something real
 * (not `ignore`). Hands it to the renderer to actually send — it owns the WS
 * — and shows "Sent" / "Not sent — tap to retry" on the result, keeping
 * everything needed to retry (spec/09: never silently lost).
 */
function dispatchNotificationAction(opts: {
  title: string;
  chatId?: string;
  actions?: NotifyActionsPayload;
  index?: number;
  replyText?: string;
}): void {
  const intent = decideDesktopIntent(opts.actions, {
    index: opts.index,
    replyText: opts.replyText,
  });
  if (intent.kind === 'ignore' || !opts.chatId || !mainWindow) return;
  const chatId = opts.chatId;
  const requestId = `notif-send-${++notificationSendCounter}`;
  pendingNotificationSends.set(requestId, (ok: boolean) => {
    pendingNotificationSends.delete(requestId);
    showNativeNotification({
      title: opts.title,
      body: ok ? 'Sent' : 'Not sent — tap to retry',
      ...(ok
        ? {}
        : {
            retry: { chatId, actions: opts.actions, index: opts.index, replyText: opts.replyText },
          }),
    });
  });
  sendWhenReady(mainWindow, 'patch:notification-send', { requestId, chatId, intent });
}

/**
 * spec/14 ## Manager incoming-call UX: foreground the main window. On macOS a
 * renderer `window.focus()` cannot raise a backgrounded/minimised app window —
 * only the main process can, and the app must steal focus from whatever app is
 * frontmost. NO FALLBACK: create the window if it was closed so the banner has
 * somewhere to render.
 */
export function raiseMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  // Briefly assert always-on-top so the OS lifts it above the focused app,
  // then release so it behaves normally once raised.
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  mainWindow.setAlwaysOnTop(false);
  // macOS: steal activation from the frontmost app so the window truly comes
  // forward even when another app is active.
  if (process.platform === 'darwin') {
    app.dock?.show();
    app.focus({ steal: true });
  }
  logDesktopEvent({ type: 'incoming-call:raise' });
}

function registerIpc(): void {
  // spec/02 § Browser — In the Patch app: a large view of an agent tab shows
  // the tab itself, laid over the view's place in the window.
  ipc.handle(
    'patch:agent-browser:owns',
    'app',
    (_e, targetId: unknown) =>
      typeof targetId === 'string' && agentBrowser !== null && agentBrowser.owns(targetId),
  );
  ipc.on('patch:agent-browser:show', 'app', (e, payload: unknown) => {
    const p = payload as {
      targetId?: unknown;
      rect?: { x: number; y: number; width: number; height: number };
    };
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!agentBrowser || !win || typeof p.targetId !== 'string' || !p.rect) return;
    // The page measures in CSS pixels; the window lays views out in its own.
    const z = e.sender.getZoomFactor();
    agentBrowser.show(p.targetId, win, {
      x: p.rect.x * z,
      y: p.rect.y * z,
      width: p.rect.width * z,
      height: p.rect.height * z,
    });
  });
  ipc.on('patch:agent-browser:hide', 'app', (_e, payload: unknown) => {
    const targetId = (payload as { targetId?: unknown }).targetId;
    if (agentBrowser && typeof targetId === 'string') agentBrowser.hide(targetId);
  });
  ipc.on('patch:request-raise', 'app', () => raiseMainWindow());
  // The renderer owns the chat store, so it reports whether any agent is
  // working and main only swaps the menu-bar image.
  // The call a window holds, for the menu bar (tray-call.ts). A window that
  // goes away takes its call's entry with it.
  ipc.on('patch:call', 'app', (e, raw: unknown) => {
    const id = e.sender.id;
    const call = parseTrayCall(raw);
    if (call !== null && !trayCallWatched.has(id)) {
      trayCallWatched.add(id);
      e.sender.once('destroyed', () => {
        trayCallWatched.delete(id);
        if (trayCalls.set(id, null)) refreshTrayCall();
      });
    }
    if (trayCalls.set(id, call)) refreshTrayCall();
  });
  ipc.on('patch:agent-working', 'app', (_e, working: unknown) => {
    if (typeof working !== 'boolean') {
      throw new Error('patch:agent-working expects a boolean');
    }
    setTrayWorking(working);
  });
  // The renderer reporting which chat its window has open; published for
  // Foreman (front-chat.ts). A malformed payload is refused loudly.
  ipc.on('patch:open-chat', 'app', (_e, payload: unknown) => {
    const chat = parseOpenChat(payload, Date.now());
    if (!chat) throw new Error(`patch:open-chat: malformed payload ${JSON.stringify(payload)}`);
    writeFrontChat(app.getPath('home'), chat);
  });
  ipc.handle('patch:notifications-off:get', 'app', () => notificationsMaster().isOff());
  ipc.handle('patch:notifications-off:set', 'app', (_e, off: unknown) => {
    if (typeof off !== 'boolean') throw new Error('patch:notifications-off:set expects a boolean');
    notificationsMaster().set(off);
  });
  ipc.on(
    'patch:notify',
    'app',
    (
      _e,
      payload: {
        title: string;
        body: string;
        chatId?: string;
        cardId?: string;
        hostId?: string;
        priority?: NotifyPriority;
        kind?: 'message' | 'call' | 'batch' | 'ask' | 'sign-in' | 'host-health' | 'signin-request';
        actions?: NotifyActionsPayload;
      },
    ) => {
      if (typeof payload?.title === 'string' && typeof payload?.body === 'string') {
        const args: Parameters<typeof showNativeNotification>[0] = {
          title: payload.title,
          body: payload.body,
        };
        if (payload.chatId !== undefined) args.chatId = payload.chatId;
        if (typeof payload.cardId === 'string') args.cardId = payload.cardId;
        if (typeof payload.hostId === 'string') args.hostId = payload.hostId;
        if (
          payload.priority === 'silent' ||
          payload.priority === 'normal' ||
          payload.priority === 'urgent'
        ) {
          args.priority = payload.priority;
        }
        if (payload.kind !== undefined) args.kind = payload.kind;
        if (payload.actions !== undefined) args.actions = payload.actions;
        showNativeNotification(args);
      }
    },
  );
  // spec/09 § Notification actions — the renderer's answer to a
  // `patch:notification-send` it was asked to deliver.
  ipc.on(
    'patch:notification-send-result',
    'app',
    (_e, payload: { requestId?: unknown; ok?: unknown }) => {
      if (typeof payload?.requestId !== 'string' || typeof payload?.ok !== 'boolean') return;
      const resolve = pendingNotificationSends.get(payload.requestId);
      resolve?.(payload.ok);
    },
  );
  // spec/16 § Timers and alarms — every live timer, from the renderer's socket.
  ipc.on('patch:timers', 'app', (_e, timers: unknown) => {
    if (!Array.isArray(timers)) throw new Error('patch:timers expects an array of timers');
    timerRinger.update(timers as RingingTimer[]);
  });
  ipc.handle('patch:get-events', 'app', () => eventLog);
  ipc.handle('patch:meeting-detection:get-state', 'app', () => meetingDetectionState);
  // The lightbox's Copy image: Chromium's async clipboard rejects an image write
  // in the packaged app, so the renderer hands over PNG bytes to write natively.
  ipc.handle('patch:copy-image', 'app', (_e, png: unknown) => {
    if (!(png instanceof Uint8Array)) throw new Error('copy-image: expected PNG bytes');
    const img = nativeImage.createFromBuffer(Buffer.from(png));
    if (img.isEmpty()) throw new Error('copy-image: bytes are not a decodable image');
    const data = new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' });
    return clipboard.write([new ClipboardItem({ 'image/png': data })]);
  });
  // A view_file card's "open file" / "open folder": the host reported where the
  // file sits on disk, and this runs on the host the host runs on. The
  // renderer only offers these when this Mac's own host owns the chat. A path
  // that is not absolute, or that no longer exists, throws back to the card.
  // "Open file" on anything but an inert document shows it in its folder.
  ipc.handle('patch:open-path', 'app', async (_e, payload: { path?: unknown; mode?: unknown }) => {
    const path = payload?.path;
    const mode = payload?.mode;
    if (typeof path !== 'string' || !isAbsolute(path)) {
      throw new Error('open-path: expected an absolute path');
    }
    if (mode !== 'file' && mode !== 'folder') throw new Error('open-path: mode is file or folder');
    if (!existsSync(path)) throw new Error(`open-path: ${path} no longer exists`);
    const file = mode === 'file' ? openableFile(path) : null;
    if (file === null) {
      shell.showItemInFolder(path);
      return;
    }
    const failure = await shell.openPath(file);
    if (failure !== '') throw new Error(`open-path: ${failure}`);
  });
  // spec/14 § New windows — the renderer's explicit "open in new window"
  // actions (lib/newWindow.ts), never a link the user clicked (those stay on
  // the `setWindowOpenHandler` deny-and-hand-to-browser path above). A
  // malformed payload is a no-op: there is no user-supplied string here to
  // refuse loudly over, only a caller bug.
  ipc.on('patch:window:open', 'app', (_e, payload: { path?: string; size?: unknown }) => {
    const path = payload?.path;
    if (typeof path === 'string' && path.startsWith('/'))
      openChildWindow(path, parseWindowSize(payload?.size));
  });
}

/**
 * A release can carry the Mac app forward unchanged, so the app's own version
 * may be older than the release that was downloaded. About names the server's
 * release beside the app build when they differ, so neither is hidden.
 */
async function showServerVersionInAbout(origin: string): Promise<void> {
  try {
    const res = await fetch(`${origin}/api/healthz`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`healthz answered ${res.status}`);
    const { version } = (await res.json()) as { version?: string };
    const appVersion = app.getVersion();
    if (!version || version === appVersion) return;
    app.setAboutPanelOptions({
      applicationVersion: `${appVersion} (release ${version})`,
      version: '',
    });
  } catch (err) {
    console.warn('[patch] about: could not read the server version', err);
  }
}

function registerSystemIpc(): void {
  // spec/09 § Presence heuristic — how long since ANY input on this host, in
  // any app, and whether it is locked or asleep. The server reads it to decide
  // whether the user is at the computer; a change in `away` is pushed to every
  // window so it reports at once instead of at its next 15s tick.
  const systemPresence = new SystemPresence(powerMonitor, () => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('patch:system-away-changed');
    }
  });
  systemPresence.start();
  ipc.handle('patch:system-presence', 'app', () => systemPresence.read());
  // Meeting mode: start/stop the system-audio tap and stream its PCM to the
  // renderer that asked. A tap left running by a renderer that reloaded is
  // replaced, not refused.
  ipc.handle('patch:system-audio:start', 'app', async (e) => {
    const sender = e.sender;
    systemAudio.stop();
    await systemAudio.start({
      onPcm: (pcm) => {
        if (!sender.isDestroyed()) sender.send('patch:system-audio', pcm);
      },
      onFailed: (message) => {
        if (!sender.isDestroyed()) sender.send('patch:system-audio-failed', { message });
      },
    });
    meetingPermissionDeps.rememberCallAudio();
    sender.once('destroyed', () => systemAudio.stop());
  });
  // Meeting mode: where the three macOS permissions stand, and asking for one.
  // Null off macOS, where there is nothing to set up.
  const callAudioMark = join(app.getPath('userData'), 'call-audio-allowed');
  // A quiet test instance has fake sources in place of the mic, the tap and Accessibility;
  // macOS has nothing to grant for those (quiet-instance.ts).
  const standIn = QUIET
    ? standInPermissions(process.env, (name) => app.commandLine.hasSwitch(name))
    : { microphone: false, callAudio: false, accessibility: false };
  const meetingPermissionDeps: MeetingPermissionDeps = {
    micStatus: () =>
      standIn.microphone ? 'granted' : systemPreferences.getMediaAccessStatus('microphone'),
    askMic: () =>
      standIn.microphone
        ? Promise.resolve(true)
        : systemPreferences.askForMediaAccess('microphone'),
    accessibilityTrusted: (prompt) =>
      standIn.accessibility || systemPreferences.isTrustedAccessibilityClient(prompt),
    probeCallAudio: () =>
      probeSystemAudio(
        helperPath({
          packaged: app.isPackaged,
          resourcesPath: process.resourcesPath,
          devDir: __dirname,
        }),
      ),
    callAudioKnown: () => standIn.callAudio || existsSync(callAudioMark),
    rememberCallAudio: () => writeFileSync(callAudioMark, ''),
  };
  ipc.handle('patch:meeting-permissions', 'app', () =>
    process.platform === 'darwin' ? readMeetingPermissions(meetingPermissionDeps) : null,
  );
  ipc.handle('patch:meeting-permission:request', 'app', (_e, kind: MeetingPermissionKind) =>
    requestMeetingPermission(kind, meetingPermissionDeps),
  );
  ipc.on('patch:system-audio:stop', 'app', () => systemAudio.stop());
  // What a call's audio ran on (microphone, output, processing), for tracing a call that misbehaved.
  ipc.on('patch:call-audio', 'app', (_e, detail: unknown) => {
    if (typeof detail === 'string') uiLog('call-audio', detail.slice(0, 600));
  });
  // `patch logs pull`: this window's developer log since a time, for the server to hand on.
  ipc.handle('patch:ui-log:read', 'app', (_e, sinceMs: number) => readUiLog(sinceMs));
  // Report a problem's zip (spec/21): into Downloads, never over a file already there.
  ipc.handle('patch:download:save', 'app', (_e, name: unknown, bytes: unknown) => {
    if (typeof name !== 'string' || !(bytes instanceof Uint8Array)) {
      throw new Error('save-download: expected a file name and bytes');
    }
    return saveDownload(app.getPath('downloads'), name, bytes);
  });
  // Meeting mode, opt-in: raw lanes saved to userData/meeting-recordings/<time>/
  // so the system-audio level and the echo canceller can be checked.
  let recorder: MeetingRecorder | null = null;
  ipc.on('patch:meeting-recording:chunk', 'app', (_e, lane: string, pcm: Uint8Array) => {
    recorder ??= new MeetingRecorder(
      join(
        app.getPath('userData'),
        'meeting-recordings',
        new Date().toISOString().replace(/[:.]/g, '-'),
      ),
    );
    recorder.append(lane, Buffer.from(pcm));
  });
  ipc.handle('patch:meeting-recording:end', 'app', () => {
    const done = recorder;
    recorder = null;
    done?.end();
    return done?.dir ?? null;
  });
  // Meeting mode: who is lit up on the call, read through macOS Accessibility.
  // A failure (e.g. permission not granted) is sent to the renderer to show.
  let stopSpeakers: (() => void) | null = null;
  const endSpeakers = (): void => {
    stopSpeakers?.();
    stopSpeakers = null;
  };
  ipc.on('patch:meeting-speakers:start', 'app', (e) => {
    const sender = e.sender;
    endSpeakers();
    try {
      stopSpeakers = watchSpeakers(
        helperPath({
          packaged: app.isPackaged,
          resourcesPath: process.resourcesPath,
          devDir: __dirname,
        }),
        {
          onSnapshot: (snapshot) => {
            if (!sender.isDestroyed()) sender.send('patch:meeting-speakers', snapshot);
          },
          onFailed: (message) => {
            if (!sender.isDestroyed()) sender.send('patch:meeting-speakers-failed', { message });
          },
        },
      );
    } catch (err) {
      sender.send('patch:meeting-speakers-failed', { message: (err as Error).message });
    }
    sender.once('destroyed', endSpeakers);
  });
  ipc.on('patch:meeting-speakers:stop', 'app', endSpeakers);
  // spec/02 § Desktop app and the local host — whether this Mac runs a
  // host, and installing one with a pairing code the SPA just minted.
  // "Parakeet on this computer" dictation (spec/07 § Dictation engines, `local`).
  // The models are this app's own copy under userData; the recogniser runs in
  // worker threads here, so no audio leaves this machine.
  const localStt = new LocalSttController({
    modelsDir: join(app.getPath('userData'), 'models'),
    engines: () => {
      const modelsDir = join(app.getPath('userData'), 'models');
      const sherpa = app.isPackaged
        ? join(
            process.resourcesPath,
            'app.asar.unpacked',
            'node_modules',
            'sherpa-onnx-node',
            'sherpa-onnx.js',
          )
        : require.resolve('sherpa-onnx-node');
      const o = {
        sherpa,
        liveDir: modelDir(modelsDir, 'live'),
        accurateDir: modelDir(modelsDir, 'accurate'),
      };
      localSttAccurate ??= new SherpaAccurateEngine(o);
      return { live: new SherpaLiveEngine(o), accurate: localSttAccurate };
    },
  });
  let localSttAccurate: SherpaAccurateEngine | undefined;
  ipc.handle('patch:local-stt:status', 'app', () => localStt.status());
  ipc.handle('patch:local-stt:download', 'app', (e) =>
    localStt.download((p) => {
      if (!e.sender.isDestroyed()) e.sender.send('patch:local-stt:progress', p);
    }),
  );
  ipc.handle('patch:local-stt:start', 'app', (e) => {
    const sender = e.sender;
    localStt.start((ev) => {
      if (!sender.isDestroyed()) sender.send('patch:local-stt:event', ev);
    });
  });
  ipc.on('patch:local-stt:pcm', 'app', (_e, pcm: unknown) => {
    if (pcm instanceof Int16Array) localStt.push(pcm);
  });
  ipc.handle('patch:local-stt:finish', 'app', () => localStt.finish());
  // A direct call's speech to text (spec/07 § Direct calls): one utterance, read once.
  ipc.handle('patch:local-stt:read', 'app', (_e, pcm: unknown) => {
    if (!(pcm instanceof Int16Array)) throw new Error('a read takes 16 kHz PCM16 samples');
    return localStt.read(pcm);
  });
  // Kokoro on this computer: a direct call's text to speech (spec/07 § Direct calls).
  const localTts = new LocalTtsController({
    modelsDir: join(app.getPath('userData'), 'models'),
    makeEngine: (dir) =>
      new SherpaKokoroEngine({
        sherpa: app.isPackaged
          ? join(
              process.resourcesPath,
              'app.asar.unpacked',
              'node_modules',
              'sherpa-onnx-node',
              'sherpa-onnx.js',
            )
          : require.resolve('sherpa-onnx-node'),
        dir,
      }),
  });
  ipc.handle('patch:local-tts:status', 'app', () => localTts.status());
  ipc.handle('patch:local-tts:download', 'app', (e) =>
    localTts.download((p) => {
      if (!e.sender.isDestroyed()) e.sender.send('patch:local-tts:progress', p);
    }),
  );
  ipc.handle(
    'patch:local-tts:speak',
    'app',
    (_e, text: unknown, voice: unknown, speed: unknown) => {
      if (typeof text !== 'string' || typeof voice !== 'string' || typeof speed !== 'number') {
        throw new Error('speak takes text, a voice and a speed');
      }
      return localTts.speak(text, voice, speed);
    },
  );
  const warmKokoro = (): void => {
    localTts.warm().catch((err: Error) => console.error(`Kokoro warm-up failed: ${err.message}`));
  };
  warmKokoro();
  setInterval(warmKokoro, KOKORO_WARM_INTERVAL_MS).unref();
  ipc.on('patch:local-stt:cancel', 'app', () => localStt.cancel());
  // The welcome page's notifications step: macOS asks when an app first posts
  // one, so this posts it, once per device, at the moment the page explains why.
  const notificationAskedFile = (): string =>
    join(app.getPath('userData'), 'notification-permission-asked.json');
  // Whether macOS has been asked already, so going back to the step (or running
  // setup again) shows it done rather than offering to ask a second time.
  ipc.handle('patch:notifications:asked', 'app', () => existsSync(notificationAskedFile()));
  ipc.handle('patch:notifications:ask', 'app', () => {
    if (QUIET) return;
    askNotificationPermissionOnce({
      platform: process.platform,
      file: notificationAskedFile(),
      show: () =>
        new Notification({
          title: 'Patch notifications are on',
          body: 'You will be told here when a chat needs you.',
        }).show(),
    });
  });
  // spec/05 § Keep running — Account → This device reads and changes whether the
  // OS starts Patch at login.
  ipc.handle('patch:open-at-login:get', 'app', () => openAtLoginState(openAtLoginHost()));
  ipc.handle('patch:open-at-login:set', 'app', (_e, on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('on must be true or false');
    return setOpenAtLogin(openAtLoginHost(), on);
  });
  ipc.handle('patch:local-host:status', 'app', () => localHostStatus(app.getPath('home')));
  // Restart host: kill the host process on this computer and start a fresh one.
  // The way back from a host that hung, with no terminal and no log-out.
  const askOver = (sender: Electron.WebContents) => (options: Electron.MessageBoxOptions) => {
    const win = BrowserWindow.fromWebContents(sender);
    if (!win) throw new Error('local-host: the calling window has gone');
    return dialog.showMessageBox(win, options);
  };
  ipc.handle('patch:local-host:restart', 'app', async (e) => {
    if (!localHostStatus(app.getPath('home')).installed) {
      throw new Error('This computer does not run a Patch host.');
    }
    await ifConfirmed('restart', askOver(e.sender), () => localHostProcess().restart(), undefined);
  });
  ipc.handle('patch:local-host:default-name', 'app', () => machineName());
  // The page states this computer's identity on every connect (spec/10 § Surface
  // linking). Synchronous: the preload needs it before the page's first frame.
  // Which server the page talks to when its own address is the app's own (patch://app); pairing codes
  // and install commands show its lasting address. Empty when the page is on the server itself.
  ipc.sync('patch:server-origin', 'app', () => upstream?.origin ?? '');
  ipc.sync('patch:server-address', 'app', () => upstream?.address ?? '');
  ipc.sync('patch:shell-version', 'app', () => app.getVersion());
  ipc.sync('patch:device-identity', 'app', () => {
    try {
      return { deviceId: machineId(), deviceName: machineName() };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
  ipc.handle('patch:local-host:install', 'app', (e, payload: { code?: unknown; name?: unknown }) =>
    ifConfirmed(
      'install',
      askOver(e.sender),
      () =>
        installLocalHost({
          serverUrl: serverOrigin(upstreamUrl()),
          code: typeof payload?.code === 'string' ? payload.code : '',
          name:
            typeof payload?.name === 'string' && payload.name.trim()
              ? payload.name.trim()
              : undefined,
          home: app.getPath('home'),
          hostDir: join(process.resourcesPath, 'host'),
        }),
      { ok: false, exitCode: null, output: 'Install cancelled.' },
    ),
  );
}

/**
 * Are we the Electron app entry point (i.e. launched as `electron
 * dist/main.js` or the packaged app), as opposed to being `require()`-d by a
 * smoke/test harness that drives our exports directly?
 *
 * The classic Node idiom `require.main === module` is ALWAYS false under
 * Electron: Electron loads the main script through its own bootstrap, not via
 * CommonJS, so `require.main` is `undefined`. Relying on it left the whole
 * shell (window, tray, global hotkeys, incoming-call raise) un-bootstrapped on
 * every real launch. Instead, compare the resolved entry script
 * (`process.argv[1]`) against this file. When a harness requires us, argv[1]
 * is the harness script — not main.js — so bootstrap is correctly skipped.
 */
function isAppEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  return real(entry) === real(__filename);
}

/**
 * What the shell looks like to the first-run page (spec/05 § Desktop first run):
 * a small window of its own asking where Patch runs, answered over IPC. With
 * `offerMove` it first asks to move the app to Applications.
 */
function showSetupWindow(offerMove = false): {
  window: BrowserWindow;
  ui: {
    choose(): Promise<SetupChoice>;
    /** The answer to "Move Patch to Applications?": true to move. */
    moveAnswer(): Promise<boolean>;
    progress(m: string): void;
    fail(m: string, detail?: string): void;
  };
} {
  // The same size and place the main window opens at: the steps after this one
  // are the app's own welcome route in that window, so a narrower setup window
  // made the whole thing jump wider after the computer was named.
  const placement = mainWindowPlacement();
  const window = new BrowserWindow({
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
    title: 'Patch',
    // A quiet instance (a test run beside a real Patch) puts nothing on screen.
    show: !QUIET,
    resizable: false,
    ...documentWindowChrome(),
    webPreferences: {
      preload: join(__dirname, 'setup-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const page = join(__dirname, 'setup.html');
  ipc.admit(window.webContents, 'setup', pathToFileURL(page).href);
  void window.loadFile(page, offerMove ? { hash: 'move' } : {});
  let pending: ((c: SetupChoice) => void) | null = null;
  let pendingMove: ((yes: boolean) => void) | null = null;
  const channels = [
    ipc.on('patch:setup:choose', 'setup', (_e, choice: SetupChoice) => {
      pending?.(choice);
      pending = null;
    }),
    ipc.handle('patch:setup:default-name', 'setup', () => machineName()),
    ipc.on('patch:setup:move', 'setup', (_e, yes: unknown) => {
      pendingMove?.(yes === true);
      pendingMove = null;
    }),
  ];
  window.once('closed', () => channels.forEach((remove) => remove()));
  return {
    window,
    ui: {
      choose: () => new Promise<SetupChoice>((resolve) => (pending = resolve)),
      moveAnswer: () => new Promise<boolean>((resolve) => (pendingMove = resolve)),
      progress: (m) => window.webContents.send('patch:setup:progress', m),
      fail: (m, detail) => window.webContents.send('patch:setup:fail', m, detail),
    },
  };
}

/** What the updater needs to run the staged screens: apply them, and reload every window onto them. */
function webBundleHooks(sync: WebBundleSync): NonNullable<UpdaterDeps['webBundle']> {
  return {
    sync,
    applyAndReload: () => {
      if (!sync.apply()) return false;
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        const url = win.webContents.getURL();
        // Only pages served from the app's own screens; the diagnostic page loads again by itself.
        if (url.startsWith(APP_URL)) win.webContents.reloadIgnoringCache();
      }
      return true;
    },
    applyForNextLaunch: () => void sync.apply(),
    inCall: () => trayCalls.current() !== null,
  };
}

function updaterDeps(): UpdaterDeps {
  const url = upstreamUrl();
  return {
    ipc,
    server: url ? { origin: serverOrigin(url), own: activeLaunch?.mode === 'local' } : null,
    showUpdating: showUpdatingWindow,
    ...(webBundleSync ? { webBundle: webBundleHooks(webBundleSync) } : {}),
  };
}

/**
 * Work out which server this app talks to (spec/05 § Desktop first run): the
 * remembered one, or the answer to the first-run question. Sets SERVER_URL, the
 * first page and the credential it takes, or quits if the question is closed
 * unanswered. A developer run (`pnpm dev`, or PATCH_DESKTOP_SERVER_URL) skips all of it.
 */
async function resolveServer(): Promise<'ready' | 'stop'> {
  if (process.env['PATCH_DESKTOP_SERVER_URL'] || !app.isPackaged) return 'ready';
  const firstRun = loadFirstRun();
  const userData = app.getPath('userData');
  console.log('[patch] start: finding its server');
  let setup: ReturnType<typeof showSetupWindow> | null = null;
  const openSetup = (offerMove: boolean): ReturnType<typeof showSetupWindow> => {
    const opened = showSetupWindow(offerMove);
    // Closing the question unanswered is declining to use the app.
    opened.window.once('closed', () => {
      if (!activeLaunch) app.exit(0);
    });
    return opened;
  };
  const ui = {
    choose: () => {
      if (!setup) setup = openSetup(false);
      return setup.ui.choose();
    },
    progress: (m: string) => setup?.ui.progress(m),
    fail: (m: string, detail?: string) => setup?.ui.fail(m, detail),
  };
  try {
    const keyStore = osKeyStore(safeStorage, process.platform);
    if (
      shouldOfferMove({
        platform: process.platform,
        packaged: app.isPackaged,
        quiet: QUIET !== null,
        inApplications: process.platform === 'darwin' && app.isInApplicationsFolder(),
        firstRun: firstRun.remembered(userData, keyStore) === null,
      })
    ) {
      setup = openSetup(true);
      if (await offerMoveToApplications(setup.ui)) return 'stop';
    }
    const launched = await firstRun.launch({
      userData,
      keyStore,
      home: app.getPath('home'),
      resources: process.resourcesPath,
      relayUrl: process.env['PATCH_RELAY_URL'] ?? DEFAULT_RELAY_URL,
      label: machineName(),
      deviceId: machineId(),
      ui,
      installHost: (origin, code, name) =>
        installLocalHost({
          serverUrl: origin,
          code,
          name,
          home: app.getPath('home'),
          hostDir: join(process.resourcesPath, 'host'),
        }),
      // Where sudo works the installer runs the host as a system job and leaves
      // no LaunchAgent plist, so the plist alone would send setup to pair it a
      // second time (a 409). An identity on disk is not proof either: it is
      // kept across servers, and a host paired to another server is not paired
      // to this one. So the identity counts only when this server lists it.
      hostInstalled: async (origin, credential) => {
        const s = localHostStatus(app.getPath('home'));
        if (s.installed) return true;
        if (s.hostId === null) return false;
        const res = await fetch(`${origin}/api/hosts`, {
          headers: { authorization: `Bearer ${credential}` },
        });
        if (!res.ok) throw new Error(`Asking the server for its hosts failed: HTTP ${res.status}`);
        const body = (await res.json()) as { hosts: { hostId: string }[] };
        return body.hosts.some((h) => h.hostId === s.hostId);
      },
    });
    activeLaunch = launched;
    const { origin } = new URL(launched.origin);
    const address = new URL(launched.address).origin;
    console.log(`[patch] start: ${launched.mode} server at ${address}`);
    if (launched.mode === 'local') {
      // The server moved to another machine (spec/11 § Moving the server): the next launch
      // finds it through the relay and has this Mac's agent off.
      loadFirstRun().onHandover(userData, () => {
        app.relaunch();
        app.exit(0);
      });
      // A first run has only just installed and started the host; restarting it
      // while it connects would be the very hang this exists to cure.
      if (!launched.firstRun && launched.credential !== null)
        ensureLocalHost(launched.credential, origin);
    }
    upstream = { origin, address };
    // The window runs the screens this app carries, served from here; only data comes from the server.
    const shipped = join(process.resourcesPath, 'server', 'web');
    // Their listing is in the app's archive, which macOS holds to the app's signature.
    const listing = readFileSync(join(__dirname, 'web-bundle.json'));
    webBundleStore = new BundleStore(
      join(userData, 'web-bundle'),
      { dir: shipped, listing },
      firstRun,
    );
    webBundleStore.active(); // missing screens are a fault: stop here, say so
    serveApp(webBundleStore, firstRun.appPolicy(origin));
    const keyFile = deviceKeyFile(userData);
    await settleSignIn({
      candidates: [address],
      portFile: join(userData, 'web-bundle', 'port.json'),
      keyFile,
      heldFile: pageStorageFile(userData),
      keyStore,
      log: (m) => console.log(`[patch] ${m}`),
    });
    SERVER_URL = APP_URL;
    const deviceKey = readDeviceKey(keyFile, keyStore);
    servePageSignIn(ipc, {
      credential: launched.credential,
      deviceKey,
      maySign: firstRun.isProofForNow,
      save: (credential) => firstRun.updateCredential(userData, keyStore, credential),
      pages: () => BrowserWindow.getAllWindows().map((w) => w.webContents),
    });
    serveCheck(
      ipc,
      checkBackend({
        platform: process.platform,
        userData,
        helper: () =>
          helperPath({
            packaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            devDir: __dirname,
            name: 'patch-check',
          }),
        deviceKey: () => deviceKey,
      }),
    );
    // A first run goes on to the welcome steps: AI sign-in, defaults, phone. `local`: this computer
    // runs the server and a host. `joined`: it joined an existing Patch and runs a host.
    if (launched.firstRun) {
      initialUrl = routeUrl(`welcome?machine=${launched.mode === 'local' ? 'local' : 'joined'}`);
    }
    // A server this app runs is the release it carries: nothing newer to take from it.
    if (launched.mode !== 'local') webBundleSync = new WebBundleSync(webBundleStore, origin);
    console.log(`[patch] screens: ${webBundleStore.active().version} loaded from ${APP_URL}`);
    void showServerVersionInAbout(origin);
  } catch (err) {
    // A remembered connection that cannot be brought up, or a damaged file: say
    // so and stop. Carrying on with no server would be a window with nothing in it.
    // In the log too: the dialog is all a person sees, and nothing else records it.
    const problem = err instanceof Error ? err.message : String(err);
    console.error('[patch] could not start:', problem);
    // Before the dialog, which holds this process until someone at the computer answers it: its
    // network stops too, so a newer build is looked for first.
    agentBrowser?.unavailable(problem);
    if (await updateInsteadOfStarting(updaterDeps())) return 'stop';
    dialog.showErrorBox('Patch could not start', problem);
    app.exit(1);
    return 'stop';
  }
  // The setup window stays up, showing its progress, until the main window has
  // drawn the next screen (createMainWindow): closing it here left a blank white
  // window while the welcome page loaded.
  const done = setup as ReturnType<typeof showSetupWindow> | null;
  handoverSetup = done ? done.window : null;
  return 'ready';
}

/**
 * The first run's "Move Patch to Applications?" (spec/05 § Desktop first run).
 * True when the app has been moved: Electron then quits it and opens the copy
 * in Applications, so this run goes no further. A move that fails says why on
 * the same window and the question stands.
 */
async function offerMoveToApplications(ui: {
  moveAnswer(): Promise<boolean>;
  fail(m: string): void;
}): Promise<boolean> {
  for (;;) {
    if (!(await ui.moveAnswer())) return false;
    try {
      if (app.moveToApplicationsFolder()) return true;
      ui.fail('Patch was not moved to Applications.');
    } catch (err) {
      ui.fail(
        `Patch could not be moved to Applications: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/** The relay a phone reaches this Mac's own server through, unless PATCH_RELAY_URL says otherwise. */
const DEFAULT_RELAY_URL = 'wss://relay.patchhq.dev';

/** App menu → Switch Server…: forget the server this app uses, then ask again on relaunch. */
async function switchServer(): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Switch Server', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Switch server?',
    detail:
      'This app forgets which server it uses and asks again. Nothing is deleted from any server.',
  });
  if (response !== 0) return;
  loadFirstRun().forgetConnection(
    app.getPath('userData'),
    osKeyStore(safeStorage, process.platform),
  );
  app.relaunch();
  app.quit();
}

/** A server a browser can reach, for Help → Patch on the web; nothing for one only this Mac can see. */
function webUrlForHelp(): string | undefined {
  const server = upstreamUrl();
  if (!server) return undefined;
  const host = new URL(server).hostname;
  return host === '127.0.0.1' || host === 'localhost' ? undefined : server;
}

/**
 * A copy opened while Squirrel's installer is swapping the bundle must neither run
 * nor start another update (shipit.ts): it hands over to a helper that says why.
 */
function yieldToInstaller(): boolean {
  const bundle = join(process.execPath, '..', '..', '..');
  const label = shipItLabel(bundleIdOf(bundle));
  if (!mustYield(label, runningVersion(), stagedVersion())) return false;
  logUpdate('handover', `${label} is installing; this copy quit so the install can finish`);
  showUpdateWindow({
    label,
    bundlePath: bundle,
    waitSeconds: HANDOVER_WAIT_SECONDS,
    appPid: 0,
    expectedVersion: '',
    state: 'finishing',
  });
  return true;
}

/** The window for a Restart, up before the quit so the app never just vanishes. */
function showUpdatingWindow(version: string): () => void {
  if (process.platform !== 'darwin' || !app.isPackaged) return () => undefined;
  const bundle = join(process.execPath, '..', '..', '..');
  const pid = showUpdateWindow({
    label: shipItLabel(bundleIdOf(bundle)),
    bundlePath: bundle,
    waitSeconds: HANDOVER_WAIT_SECONDS,
    appPid: process.pid,
    expectedVersion: version,
    state: 'updating',
  });
  return () => cancelUpdateWindow(pid);
}

export function bootstrap(): void {
  const refused = SHIPPED ? refusal(process.argv, process.platform) : null;
  if (refused) {
    console.error(refused);
    app.exit(1);
    return;
  }
  // Declared before the app is ready, or the window cannot load patch://app.
  registerAppScheme();
  guardEverySession(app);
  // The agent's tabs keep drawing while no window shows them, so the host's
  // live view and screenshots of a hidden tab work (agent-browser.ts).
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  // One process owns the profile. A second copy cannot open Chromium's locked
  // localStorage database and otherwise misleadingly renders the pairing page.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  if (
    process.platform === 'darwin' &&
    app.isPackaged &&
    !process.argv.includes(OPEN_WHILE_INSTALLING_ARG) &&
    yieldToInstaller()
  ) {
    app.exit(0);
    return;
  }
  app.on('second-instance', () => {
    void app.whenReady().then(() => {
      // Still starting: its window opens by itself, and one opened now would have no server.
      if (!mainWindow) return;
      const win = ensureMainWindow();
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
  });
  // macOS sends the link that launches the app before the app is ready.
  app.on('open-url', (event, link) => {
    event.preventDefault();
    openSystemLink(link);
  });
  app.whenReady().then(async () => {
    // UI activity log beside daemon.log, so a past moment can be reconstructed.
    const uiLogDir = join(app.getPath('home'), '.patch', 'logs');
    mkdirSync(uiLogDir, { recursive: true });
    initUiLog(join(uiLogDir, 'ui.log'));
    attachUiActivityLog();
    if (process.platform === 'darwin') {
      if (QUIET) app.dock?.hide();
      else app.dock?.show();
    }
    // Auto-updates swap the bundle in place; keep Spotlight pointed at it.
    // Not awaited (startup must not wait on mdimport); failure is logged loudly.
    void ensureSpotlightIndexed({
      platform: process.platform,
      isPackaged: app.isPackaged,
      // Where this copy really is: it may have been moved, or never been in Applications.
      bundlePath: join(process.execPath, '..', '..', '..'),
      run: (cmd, args) =>
        new Promise((resolve, reject) => {
          const p = spawn(cmd, args);
          let stdout = '';
          let stderr = '';
          p.stdout.on('data', (d) => (stdout += d));
          p.stderr.on('data', (d) => (stderr += d));
          p.on('error', reject);
          p.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
        }),
      log: (m) => console.log(m),
      error: (m) => console.error(m),
    }).catch((err) => console.error('[spotlight]', err));
    // The quiet test instance leaves the real app's agent-browser endpoint file
    // (~/.patch) alone, so it never starts one.
    if (!QUIET) {
      agentBrowser = new AgentBrowser({
        endpointFile: agentBrowserEndpointFile(),
        appPath: appLaunchPath(),
        version: app.getVersion(),
        log: (message, extra) => console.warn(`[patch] ${message}`, extra ?? ''),
        onUserInput: (win, targetId) => {
          if (!win.isDestroyed()) win.webContents.send('patch:agent-browser:input', { targetId });
        },
      });
    }
    // 'electron-updater' is the session the updater downloads in.
    for (const ses of [session.defaultSession, session.fromPartition('electron-updater')]) {
      loadFirstRun().keyBridgeRequests(ses, join(app.getPath('home'), '.patch'));
    }
    // Which server this app talks to — the remembered one, or the first-run
    // question — before any window shows Patch itself.
    // Moving to Applications quits this run and opens the moved copy; an error
    // that stops the start has already been shown and the app is exiting.
    if ((await resolveServer()) === 'stop') return;
    // Reload has to exist. The UI is a remote page, so when the window and the
    // deployed SPA disagree there is otherwise no way back — see app-menu.ts.
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildAppMenuTemplate(app.getName(), {
          devTools: !SHIPPED,
          openExternal: (url) => void shell.openExternal(url),
          switchServer: () => void switchServer(),
          reportProblem: () => {
            if (!mainWindow) mainWindow = createMainWindow();
            mainWindow.show();
            mainWindow.focus();
            sendWhenReady(mainWindow, 'patch:navigate', { path: '/settings/report' });
          },
          ...(webUrlForHelp() ? { webUrl: webUrlForHelp() as string } : {}),
        }),
      ),
    );
    // Enable the composer's screenshot-grab button (spec/14 § Composer): the web
    // SPA calls navigator.mediaDevices.getDisplayMedia(), which Electron refuses
    // ("Not supported") UNLESS the main process answers the request. On macOS
    // (Electron 33) `useSystemPicker: true` shows the NATIVE screen/window picker
    // — no custom UI, and it Just Works. We still register a desktopCapturer
    // fallback source so non-macOS builds capture the primary screen rather than
    // failing loudly. NO FALLBACK to a silent no-op: without this the button
    // errored on the desktop shell.
    session.defaultSession.setDisplayMediaRequestHandler(
      (_request, callback) => {
        desktopCapturer
          .getSources({ types: ['screen', 'window'] })
          .then((sources) => {
            // Video only: Meeting mode no longer shares a screen to hear the
            // call (it uses the native audio helper, `meeting-audio.ts`), so
            // nothing here ever hands out system audio.
            callback(sources.length > 0 ? { video: sources[0] } : {});
          })
          .catch(() => callback({}));
      },
      { useSystemPicker: true },
    );
    // The shell's whole permission allowlist, on the app's own origin only: the
    // mic (voice notes / voice calls) and the clipboard WRITE (the code-block
    // copy control, Copy report). Registering a handler at all replaces
    // Electron's defaults, so both have to be granted here or they fail in the
    // packaged app while working in a browser. NO FALLBACK: anything else, and
    // anything from another origin, is refused (permissions.ts).
    configurePermissions(session.defaultSession, SERVER_URL);
    // A page holding unsaved edits vetoes its own unload with `beforeunload`, and
    // Electron honours the veto silently, so app.quit() never completes and an
    // update install waits forever. Once the app has been told to quit, the page
    // does not get a vote; outside a quit the veto stands.
    app.on('web-contents-created', (_event, contents) => {
      contents.on('will-prevent-unload', (e) => {
        if ((app as unknown as { isQuitting?: boolean }).isQuitting) e.preventDefault();
      });
    });
    // NO FALLBACK: a browser that cannot listen says so; the host then fails loudly too.
    await agentBrowser?.start().catch((err: unknown) => {
      console.error('[patch] agent browser: could not start', err);
      agentBrowser?.unavailable(`its browser could not listen (${String(err)})`);
      agentBrowser = null;
    });
    if (launchPath !== null) initialUrl ??= routeUrl(launchPath);
    mainWindow = createMainWindow();
    console.log('[patch] start: main window open');
    // A password field left focused turns macOS Secure Keyboard Entry on when the
    // display wakes; drop that focus on wake and unlock (secure-input-guard.ts).
    const dropPasswordFocus = (): void => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) void blurPasswordFocus(w.webContents);
      }
      agentBrowser?.blurHiddenPasswordFields();
    };
    powerMonitor.on('resume', dropPasswordFocus);
    powerMonitor.on('unlock-screen', dropPasswordFocus);
    // A quiet instance takes no tray icon and, above all, no global hotkeys: they
    // belong to the Patch someone is actually using.
    if (!QUIET) {
      tray = createTray();
      registerGlobalHotkeys();
    }
    registerIpc();
    startMeetingDetection();
    registerSystemIpc();
    startUpdater(updaterDeps());

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
      else mainWindow?.show();
    });
  });

  app.on('before-quit', () => {
    (app as unknown as { isQuitting: boolean }).isQuitting = true;
    // A timer's sound is a separate process: it would ring on after Patch has gone.
    silenceTimerSounds();
  });

  app.on('will-quit', (e) => {
    // The agent browser's endpoint file is cleared and its tabs closed at once;
    // its socket closes with the process. Never hold the quit for it: a second
    // app.quit() while this one is still unwinding is ignored, and the app hangs.
    if (agentBrowser) {
      const browser = agentBrowser;
      agentBrowser = null;
      browser.stop().catch((err: unknown) => {
        console.error('[patch] agent browser: stopping failed', err);
      });
    }
    globalShortcut.unregisterAll();
    systemAudio.stop();
    stopMicWatch?.();
    tray?.destroy();
    // The server this Mac runs for itself (or the bridge to a relayed one) stops
    // with the app; quitting waits for it so the port is free next time.
    // Quitting ends the host process on this computer too (it is a service of its
    // own, so it would otherwise outlive the app); opening Patch starts a fresh one.
    const hostStopped =
      activeLaunch?.mode === 'local' && localHostStatus(app.getPath('home')).installed
        ? boundedStop('the host', () => localHostProcess().stop())
        : Promise.resolve();
    if (activeLaunch) {
      e.preventDefault();
      const launched = activeLaunch;
      activeLaunch = null;
      // Exit, not quit again: everything this handler cleans up is done, and a
      // second app.quit() issued while this one is still unwinding is ignored.
      // A stop that resolves at once (a remembered remote server has nothing to
      // stop) lands exactly there, and the app hung with no window, never exiting.
      // Each stop is bounded (boundedStop), so this always reaches the exit.
      void Promise.all([hostStopped, boundedStop('the server', () => launched.stop())]).finally(
        () => app.exit(0),
      );
    }
  });

  // Keep running with no windows so the tray and hotkeys stay live — on Linux
  // too. Closing the main window only hides it, so this fires in the moment
  // between the first-run window closing and Patch's own opening, and quitting
  // there ended every Linux first run just as it succeeded. Quit is in the tray
  // menu and the app menu; launching the app again shows its window.
  app.on('window-all-closed', () => undefined);
}

// A PACKAGED app is always the entry — Electron loads `main` from package.json,
// so `process.argv[1]` is NOT main.js and `isAppEntry()` would wrongly return
// false, leaving the app running with no window/tray ("won't launch"). The argv
// check only matters in dev, to skip bootstrap when a test harness imports us.
if (app.isPackaged || isAppEntry()) {
  bootstrap();
}
