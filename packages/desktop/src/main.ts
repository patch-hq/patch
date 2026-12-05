// Electron main process — group 19 desktop shell.
//
// Surfaces:
//   - Main BrowserWindow loads the deployed web SPA (PATCH_SERVER_URL) in
//     production, the vite dev server in dev (default :5173).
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
import { parseOpenChat, writeFrontChat } from './front-chat';
import { spawn, spawnSync } from 'node:child_process';
import { ensureSpotlightIndexed } from './spotlight';
import { APP_NAME } from './app-id';
import { KeepRunning, OPENED_AT_LOGIN_ARG, setLinuxAutostart } from './keep-running';
import { applyMacLoginItem, macLoginItemBlocker, shouldOfferMove } from './app-location';
import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  session,
  desktopCapturer,
  dialog,
  screen,
  shell,
  systemPreferences,
  webContents,
  autoUpdater as squirrel,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import { isAbsolute, join } from 'node:path';
import {
  realpathSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  appendFileSync,
  mkdirSync,
} from 'node:fs';
import {
  diagnoseUpdater,
  emptyPersisted,
  createInstaller,
  initialUpdaterState,
  parsePersisted,
  persistedOf,
  createCheckRunner,
  reduceUpdater,
  savePersisted,
  shouldPollFeed,
  type UpdaterEvent,
  type UpdaterState,
} from './updater';
import { appendUpdateLog, type UpdateLogEvent } from './updateLog';
import { buildContextMenuTemplate } from './context-menu';
import { buildAppMenuTemplate } from './app-menu';
import { InAppBrowser } from './in-app-browser';
import { AgentBrowser, agentBrowserEndpointFile } from './agent-browser';
import { blurPasswordFocus } from './secure-input-guard';
import { PANEL_WIDTH_FRACTION } from './in-app-browser-layout';
import { routeLink, routeWindowOpen } from './link-policy';
import { parseWindowSize, type ChildWindowSize } from './window-size';
import { windowChrome } from './window-chrome';
import { parseSavedPlacement, resolvePlacement, type DisplayInfo } from './window-bounds';
import { decideTrayClick } from './tray-toggle';
import { TrayCalls, parseTrayCall, trayCallMenuItems, trayTitle, trayToolTip } from './tray-call';
import { configurePermissions } from './permissions';
import { askNotificationPermissionOnce } from './notificationPrompt';
import { loadRetryDelay, shouldRetryLoad } from './load-retry';
import { MOUNT_DEADLINE_MS, MOUNT_PROBE, blankWindowPage } from './blank-window';
import { readHostLink, serverLostText, watchServerLink } from './server-watch';
import {
  ensureHostAnswering,
  friendlyComputerName,
  hostProcess,
  installLocalHost,
  HOST_SERVICE_LABEL,
  localHostStatus,
  serverOrigin,
} from './local-host';
import { hostAnswers, kickstartHost, watchHost } from './host-watchdog';
import { LocalSttController } from './local-stt-controller';
import { modelDir } from './local-stt-models';
import { SherpaAccurateEngine, SherpaLiveEngine } from './local-stt-workers';
import { KOKORO_WARM_INTERVAL_MS, LocalTtsController, SherpaKokoroEngine } from './local-tts';
import { SystemPresence } from './system-presence';
import { loadFirstRun, type SetupChoice } from './first-run-api';
import { NotificationsMaster } from './notificationsMaster';
import { toastSound, URGENT_TOAST_SOUND, type NotifyPriority } from './toastSound';
import { RING_REPEAT_MS, TimerRinger, type RingingTimer } from './timer-ring';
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
import { createFileLogger, ignoreStreamEpipe, survivesNetworkErrors } from './stdio-guard';
import { initUiLog, uiLog } from './ui-activity-log';
import { attachUiActivityLog } from './ui-activity-hooks';
import {
  buildNotificationExtras,
  decideDesktopIntent,
  type NotifyActionsPayload,
} from './notificationActions';

// NO server address is built into the app (spec/05 § Desktop first run). A
// packaged app learns which server it uses from the first run and remembers it;
// `pnpm dev` runs against the local vite SPA; PATCH_SERVER_URL overrides either
// way (a developer's escape hatch, never a default).
const DEV_SERVER_URL = 'http://localhost:5173/app/';
/** The SPA's base URL, once known. Set before any window is created. */
let SERVER_URL = process.env['PATCH_SERVER_URL'] ?? (app.isPackaged ? '' : DEV_SERVER_URL);
/** The first page the main window loads: SERVER_URL plus the credential in its fragment. */
let initialUrl: string | null = null;
/** What the first run started (the local server, a relay bridge), to stop at quit. */
let activeLaunch: { stop(): Promise<void>; mode?: 'local' | 'remote' | 'relay' } | null = null;
/**
 * spec/05 § Keep running — present only when this computer runs Patch itself:
 * open at login, and the system kept awake on mains power so a phone reaches it.
 */
let keepRunning: KeepRunning | null = null;
/** The setup window, kept on screen until the main window has drawn its first screen. */
let handoverSetup: BrowserWindow | null = null;
/** The command-line flag that tells the main window's preload this computer runs Patch. */
const LOCAL_MACHINE_ARG = '--patch-local-machine';

// Group 20 fix-7 (DX-11): the global hotkey is configurable via env.
// Default `Control+Space` collides with macOS "Select previous input
// source"; users can pick e.g. `Alt+Space` or `CommandOrControl+Shift+P`
// without rebuilding.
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
if (QUIET) app.setPath('userData', QUIET.userDataDir);

// A dead stdout (terminal/parent gone) must never throw in main.
ignoreStreamEpipe(process.stdout);
ignoreStreamEpipe(process.stderr);
survivesNetworkErrors(process, (line) => console.error(line));

const GLOBAL_HOTKEY = process.env['PATCH_GLOBAL_HOTKEY'] ?? 'Control+Space';
// spec/14 ## Global hotkey: ⌃⇧Space → toggle a voice CALL with Manager
// (distinct from ⌃Space, which is the press-and-hold voice NOTE). Configurable.
const GLOBAL_CALL_HOTKEY = process.env['PATCH_GLOBAL_CALL_HOTKEY'] ?? 'Control+Shift+Space';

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

// The embedded web panel (spec/14 § Links and the web panel), bound to the main
// window. Lazily created the first time PATCH asks to show a page, so a session
// that never opens one pays nothing.
let inAppBrowser: InAppBrowser | null = null;

/** The module's web panel (test/smoke introspection). */
export function getInAppBrowser(): InAppBrowser | null {
  return inAppBrowser;
}

// The panel's dragged width SHARE (spec/14 § Links and the web panel: "the
// width persists across opens and restarts; window resizes keep the same
// share"). Owned here rather than on the InAppBrowser instance alone because a
// link clicked in another window tears the instance down and rebuilds it
// (openInAppBrowser), and a link Patch opens on its own never round-trips
// through the renderer first — main has to already know the share before any
// panel exists.
let panelWidthFraction = PANEL_WIDTH_FRACTION;
const PANEL_LAYOUT_FILE = (): string => join(app.getPath('userData'), 'panel-layout.json');

/** A missing or corrupt file is a legitimate first-run state (the default
 * share), not a silenced error — same reasoning as readDesktopBuildInfo below. */
function loadPanelWidthFraction(): number {
  try {
    const parsed = JSON.parse(readFileSync(PANEL_LAYOUT_FILE(), 'utf8')) as {
      widthFraction?: unknown;
    };
    return typeof parsed.widthFraction === 'number' ? parsed.widthFraction : PANEL_WIDTH_FRACTION;
  } catch {
    return PANEL_WIDTH_FRACTION;
  }
}

// Debounced: a drag fires resizeTo() on every pointermove, and writeFileSync
// on each of those would block the main process dozens of times a second.
let panelWidthSaveTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePanelWidthSave(fraction: number): void {
  panelWidthFraction = fraction;
  if (panelWidthSaveTimer) clearTimeout(panelWidthSaveTimer);
  panelWidthSaveTimer = setTimeout(() => {
    panelWidthSaveTimer = null;
    try {
      writeFileSync(PANEL_LAYOUT_FILE(), JSON.stringify({ widthFraction: panelWidthFraction }));
    } catch (err) {
      console.error('[panel] failed to persist width', err);
    }
  }, 200);
}

/**
 * Open `url` in the embedded web panel bound to `win`, (re)creating the
 * controller if the previous one's window was torn down. Two callers: a page
 * PATCH wants to show (`patch:panel:open`), and a link the user CHOSE to open
 * in Patch — a plain click, or the right-click "Open Link in Patch" (spec/14 §
 * Links and the web panel). The panel's toolbar carries an "open in browser"
 * button so its page can always be popped back out.
 *
 * There is exactly ONE panel app-wide: the `patch:iab:*` toolbar channels are
 * global, so a second controller in another window would leave buttons driving
 * the wrong page. A link clicked in a different window therefore MOVES the
 * panel — the old one is closed first, which also restores that window's full
 * width (its inset goes back to 0) instead of stranding a dead gap beside it.
 */
export function openInAppBrowser(win: BrowserWindow, url: string): void {
  if (inAppBrowser && !inAppBrowser.isDestroyed() && inAppBrowser.parentWindow() !== win)
    inAppBrowser.close();
  if (!inAppBrowser || inAppBrowser.isDestroyed() || inAppBrowser.parentWindow() !== win)
    inAppBrowser = new InAppBrowser(win, panelWidthFraction);
  inAppBrowser.open(url);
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
    | 'auto-update:available'
    | 'auto-update:downloaded'
    | 'window:hidden'
    | 'window:load-retry'
    | 'window:blank'
    | 'window:load-failed'
    | 'window:render-process-gone'
    | 'meeting:detection-off'
    | 'meeting:detection-restart'
    | 'meeting:detection-recovered'
    | 'meeting:detection-unsupported'
    | 'meeting:prompt-shown'
    | 'meeting:auto-ended'
    | 'server-watch:error'
    | 'host-watchdog:restart'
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
 * Wire the shared link policy onto `win` (spec/14 § Links and the web panel).
 * The user chooses where a link opens, and the gesture IS the choice:
 *
 *   1. `window.open` / `<a target="_blank">` / a ⌘/Ctrl/Shift-click →
 *      setWindowOpenHandler → the USER's real browser. Chromium turns a
 *      modified click into a new-window request rather than a navigation, which
 *      is what makes "⌘-click for my own browser" work with no renderer code.
 *   2. A plain `<a href>` click → an IN-PLACE navigation of THIS webContents
 *      (`will-navigate`) → Patch's own web panel, beside the chat the link came
 *      from. Without the guard below, clicking an external link inside a chat
 *      would navigate the whole Patch SPA away to that site. Same-origin
 *      navigations (the SPA loading its own routes / reloading) are left alone.
 *
 * Neither route is a dead end: the panel's toolbar pops its page out to the real
 * browser, and the right-click menu below names both destinations outright.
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
    const action = routeLink(url, SERVER_URL);
    if (action.kind === 'spa') return; // in-app SPA navigation — allow.
    event.preventDefault();
    // A plain click keeps the page inside Patch. NO FALLBACK: a blocked URL is
    // dropped here, never quietly handed to the real browser instead.
    if (action.kind === 'panel') openInAppBrowser(win, action.url);
  });
  win.webContents.on('context-menu', (_event, params) => {
    void (async () => {
      // Monaco (the file editor) pops its own rich context menu — undo/redo,
      // format document, go to definition — from the SAME right-click's DOM
      // event, via a floating div. Electron's native 'context-menu' event
      // fires regardless of whether the page called preventDefault() on that
      // DOM event, so without this guard the generic Cut/Copy/Paste menu
      // below popped on top of Monaco's own menu on every right-click inside
      // the file editor. Ask the page what's under the click and stand down
      // there, leaving Monaco's own menu as the only one.
      // The same goes for the app's own right-click menu (message actions,
      // row menus: web ContextMenu, `.context-menu`). It is already open by
      // the time this event is handled, and the native menu popped on top of
      // it, so its Copy / Quote / Send items could not be reached.
      const pageOwnsMenu = await win.webContents
        .executeJavaScript(
          `!!document.querySelector('.context-menu') || !!document.elementFromPoint(${params.x}, ${params.y})?.closest('.monaco-editor')`,
        )
        .catch(() => false);
      if (pageOwnsMenu) return;

      const template = buildContextMenuTemplate(params, {
        openExternal: (url) => void shell.openExternal(url),
        // Same guard the `patch:panel:open` IPC uses: only a real http(s) page
        // may be loaded into the panel, whatever the right-clicked href said.
        openInPatch: (url) => {
          const action = routeWindowOpen(url);
          if (action.kind === 'external') openInAppBrowser(win, action.url);
        },
        writeText: (text) => clipboard.writeText(text),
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
      // See createMainWindow for why this must be false.
      backgroundThrottling: false,
    },
  });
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
    // the strip they land in; see `--overlay-titlebar-inset` in index.css.
    ...documentWindowChrome(),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      ...(keepRunning ? { additionalArguments: [LOCAL_MACHINE_ARG] } : {}),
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
    // A page that failed to load still hands over, to the load-retry screen.
    win.webContents.once('did-fail-load', hand);
  }
  void win.loadURL(initialUrl ?? SERVER_URL);
  initialUrl = null; // the credential fragment is handed over once; later loads need none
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

/** spec/12 § Server lost: surface a host that has been without its server for a minute. */
function startServerLostWatch(): void {
  const patchHome = join(app.getPath('home'), '.patch');
  let lastError = '';
  watchServerLink({
    // Only a Mac that runs a host has a link to watch.
    read: async () => {
      if (!localHostStatus(app.getPath('home')).installed) {
        return { online: true, offlineSince: null };
      }
      return readHostLink(patchHome);
    },
    onLost: (sinceMs) => {
      const text = serverLostText(sinceMs);
      tray?.setToolTip(`Patch: server unreachable`);
      if (!serverLostNotified) {
        serverLostNotified = true;
        if (!notificationsMaster().isOff()) {
          new Notification({ title: 'Patch server unreachable', body: text }).show();
        }
      }
    },
    onRestored: () => {
      serverLostNotified = false;
      tray?.setToolTip('Patch');
    },
    onError: (e) => {
      if (e.message === lastError) return;
      lastError = e.message;
      logDesktopEvent({ type: 'server-watch:error', payload: { message: e.message } });
    },
  });
}
let serverLostNotified = false;

/** Restart this Mac's host when it stops answering (macOS; a stopped host stays stopped). */
function startHostWatchdog(): void {
  if (process.platform !== 'darwin' || typeof process.getuid !== 'function') return;
  const uid = process.getuid();
  const patchHome = join(app.getPath('home'), '.patch');
  watchHost({
    answers: async () =>
      !localHostStatus(app.getPath('home')).installed || (await hostAnswers(patchHome)),
    restart: () => kickstartHost(HOST_SERVICE_LABEL, uid),
    onRestart: (ok, detail) =>
      logDesktopEvent({ type: 'host-watchdog:restart', payload: { ok, detail } }),
  });
}

/**
 * A document window's chrome on this platform. On Linux the window also names
 * its icon: the taskbar shows Electron's own otherwise, since an AppImage that
 * was never integrated into the desktop has no .desktop file to take it from.
 */
function documentWindowChrome(): ReturnType<typeof windowChrome> & { icon?: string } {
  return {
    ...windowChrome(process.platform),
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
    ...(keepRunning ? keepRunningMenuItems(keepRunning) : []),
    { type: 'separator' },
    {
      label: keepRunning ? 'Quit Patch…' : 'Quit Patch',
      click: () => void quitFromTray(),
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
 * Rebuild the tray menu after a keep-running choice changes. A Linux tray holds
 * the menu it was given rather than asking for one on each click, so its
 * checkboxes would otherwise go on showing the old choice.
 */
function refreshTrayMenu(): void {
  if (tray && process.platform !== 'darwin') tray.setContextMenu(trayMenu());
}

/** Change a keep-running choice from anywhere: the welcome step, Settings or the tray. */
function setKeepRunning(
  k: KeepRunning,
  patch: { openAtLogin?: boolean; keepAwake?: boolean },
): ReturnType<KeepRunning['set']> {
  const state = k.set(patch);
  refreshTrayMenu();
  return state;
}

/** The tray's keep-running switches: the same choices as the welcome step and Settings. */
function keepRunningMenuItems(k: KeepRunning): Electron.MenuItemConstructorOptions[] {
  const state = k.state();
  const report = (err: unknown): void =>
    dialog.showErrorBox('Patch', err instanceof Error ? err.message : String(err));
  const set = (patch: { openAtLogin?: boolean; keepAwake?: boolean }): void => {
    try {
      setKeepRunning(k, patch);
    } catch (err) {
      report(err);
    }
  };
  return [
    { type: 'separator' },
    ...(state.canOpenAtLogin
      ? [
          {
            label: 'Open at Login',
            type: 'checkbox' as const,
            checked: state.openAtLogin,
            click: (item: Electron.MenuItem) => set({ openAtLogin: item.checked }),
          },
        ]
      : []),
    {
      label: 'Keep Awake While Plugged In',
      type: 'checkbox',
      checked: state.keepAwake,
      click: (item) => set({ keepAwake: item.checked }),
    },
  ];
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

/**
 * Quit, said plainly. When this computer runs Patch, quitting stops the agents
 * here and cuts the phone off until the app is opened again, so it is asked.
 */
async function quitFromTray(): Promise<void> {
  if (keepRunning) {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'Quit Patch?',
      detail: `Agents on this computer stop, and your phone cannot reach it, until Patch is opened again. Closing the window keeps Patch running in the ${process.platform === 'darwin' ? 'menu bar' : 'tray'}.`,
    });
    if (response !== 0) return;
  }
  (app as unknown as { isQuitting: boolean }).isQuitting = true;
  app.quit();
}

/** spec/05 § Keep running: start following the user's choices on this computer. */
function startKeepRunning(userData: string, runsServer: boolean): void {
  // On Linux the login entry has to start the AppImage file itself, which only
  // a run from that file knows. On a Mac the login item is the bundle this run
  // is, registered afresh when the app has moved (app-location.ts).
  const linux = process.platform === 'linux';
  const mac = process.platform === 'darwin';
  const appImage = process.env['APPIMAGE'];
  const bundlePath = mac ? join(process.execPath, '..', '..', '..') : '';
  const macBlocker = mac ? macLoginItemBlocker(bundlePath) : null;
  const autostart = join(
    process.env['XDG_CONFIG_HOME'] ?? join(app.getPath('home'), '.config'),
    'autostart',
    'patch.desktop',
  );
  keepRunning = new KeepRunning(join(userData, 'keep-running.json'), {
    canOpenAtLogin: linux ? appImage !== undefined : macBlocker === null,
    whyNotOpenAtLogin: linux
      ? 'Patch cannot open at login here: it was not started from its AppImage'
      : (macBlocker ?? undefined),
    // A quiet instance is a test run beside a real Patch: it never registers
    // itself as a login item on the computer it runs on.
    setOpenAtLogin: (on) => {
      if (QUIET) console.log(`[patch] quiet instance: open at login ${on} not applied`);
      else if (linux) setLinuxAutostart(autostart, appImage as string, on);
      else if (mac) {
        // Only a computer that runs the server has a server agent to register.
        if (runsServer) loadFirstRun().setServerAtLogin(app.getPath('home'), userData, on);
        applyMacLoginItem(on, {
          bundlePath,
          recordFile: join(userData, 'login-item.json'),
          registered: () => app.getLoginItemSettings().openAtLogin,
          register: () => app.setLoginItemSettings({ openAtLogin: true }),
          unregister: () => app.setLoginItemSettings({ openAtLogin: false }),
          warn: (m) => console.error(`[patch] login item: ${m}`),
          info: (m) => console.log(`[patch] login item: ${m}`),
        });
      } else app.setLoginItemSettings({ openAtLogin: on });
    },
    onBattery: () => powerMonitor.isOnBatteryPower(),
    onPowerSourceChange: (cb) => {
      powerMonitor.on('on-battery', () => cb(true));
      powerMonitor.on('on-ac', () => cb(false));
    },
    holdAwake: () => powerSaveBlocker.start('prevent-app-suspension'),
    releaseAwake: (id) => powerSaveBlocker.stop(id),
  });
  keepRunning.start();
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
  void win.loadURL(voiceOverlayUrl());
  return win;
}

/**
 * Re-dial a window whose DOCUMENT load failed (spec/12 § Connection diagnostics
 * screen; see `load-retry.ts` for why), AND a window whose renderer PROCESS
 * died out from under an already-loaded document.
 *
 * The shell IS the SPA, so either failure is one the SPA cannot heal itself —
 * `did-fail-load` leaves Chromium's error page; `render-process-gone` leaves a
 * blank/white one, because the document that would have shown an error is
 * gone along with the process that was rendering it. Nothing in Electron
 * reloads a window on its own in either case, which is what "Patch keeps
 * crashing to a white screen and needs refreshing on desktop" actually was —
 * a renderer crash (OOM, GPU fault, native asserts) with no listener to
 * recover it, so it sat blank until the user did the reload themself.
 *
 * A `patch-server` restart makes Caddy 502 for a second or two, which is
 * exactly long enough to catch a shell that happens to be loading; a renderer
 * crash has no comparable "it'll pass" window, so it gets the same ladder
 * rather than a bespoke one — sharing `attempt` means a crash-reload that
 * itself crashes still backs off and eventually gives up instead of spinning.
 *
 * The counter resets on every completed load, so the error state clears itself
 * the moment the server is back (or the reload holds), and a later blip gets
 * the full ladder again rather than resuming at its ceiling.
 */
function attachLoadRetry(win: BrowserWindow, url: string): void {
  let attempt = 0;
  win.webContents.on('did-finish-load', () => {
    attempt = 0;
    if (win.webContents.getURL().startsWith('data:')) return;
    // A document that loaded but never mounted the app is a white window
    // nothing else reports. Say so instead of leaving it blank.
    setTimeout(() => {
      if (win.isDestroyed()) return;
      void win.webContents
        .executeJavaScript(MOUNT_PROBE)
        .then((mounted: boolean) => {
          if (mounted || win.isDestroyed()) return;
          logDesktopEvent({ type: 'window:blank', payload: { url } });
          const page = blankWindowPage({ url, shellVersion: app.getVersion() });
          void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
        })
        .catch(() => {});
    }, MOUNT_DEADLINE_MS).unref?.();
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!shouldRetryLoad(errorCode, isMainFrame)) return;
    attempt += 1;
    const delay = loadRetryDelay(attempt);
    if (delay === null) {
      // NO FALLBACK: the ladder is spent, so the failure stays on screen. A
      // server that is genuinely down must look down, not look like it is
      // still trying.
      logDesktopEvent({
        type: 'window:load-failed',
        payload: { errorCode, errorDescription, attempt },
      });
      return;
    }
    logDesktopEvent({
      type: 'window:load-retry',
      payload: { errorCode, errorDescription, attempt, delay },
    });
    setTimeout(() => {
      if (!win.isDestroyed()) void win.loadURL(url);
    }, delay).unref?.();
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    // 'clean-exit' is `webContents.forcefullyCrashRenderer()` or an
    // intentional exit, not a crash — the window isn't blank, so leave it
    // alone. Everything else (crashed/abnormal-exit/oom/killed/launch-failed/
    // integrity-failure) means the process that was painting this window is
    // gone, so the document is too: reload, on the same ladder as a failed
    // load.
    if (details.reason === 'clean-exit') return;
    attempt += 1;
    const delay = loadRetryDelay(attempt);
    logDesktopEvent({
      type: 'window:render-process-gone',
      payload: { reason: details.reason, exitCode: details.exitCode, attempt, delay },
    });
    if (delay === null) return; // NO FALLBACK: ladder spent, blank screen stands.
    setTimeout(() => {
      if (!win.isDestroyed()) void win.loadURL(url);
    }, delay).unref?.();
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

/** Patch's own helper processes also open the mic (voice notes, the meeting). */
const OWN_BUNDLE_PREFIX = 'dev.patchhq.app';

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
    ...toastSound('normal'),
  });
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
        detector.update(callingAppsIn(processes, OWN_BUNDLE_PREFIX), Date.now()),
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
  const n = new Notification({
    title: opts.title,
    body: opts.body,
    ...toastSound(opts.priority),
    ...extras,
  });
  // The toast's own sound depends on the user's macOS Notification Centre
  // settings and is silently dropped when they mute it; an urgent one must be
  // heard, so play the system sound directly as well.
  if (opts.priority === 'urgent' && process.platform === 'darwin') {
    const player = spawn('afplay', [`/System/Library/Sounds/${URGENT_TOAST_SOUND}.aiff`], {
      stdio: 'ignore',
    });
    player.on('error', (err) =>
      logDesktopEvent({ type: 'notification:sound-error', payload: { error: err.message } }),
    );
  }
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
    const path = notificationClickPath(opts.kind, opts.chatId, opts.hostId);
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
 * native notification with the urgent sound and a Stop button (macOS), raised
 * again every few seconds until the timer stops. The renderer forwards every
 * `timers.changed` (`patch:timers`); Stop goes back to it (`patch:timer-stop`)
 * because it owns the credential to cancel the timer on the server.
 */
const timerToasts = new Map<string, Notification>();
const timerRinger = new TimerRinger({
  windowVisible: () =>
    mainWindow !== null &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized(),
  show: ({ id, title, body }) => {
    if (notificationsMaster().isOff()) return;
    timerToasts.get(id)?.close();
    const n = new Notification({
      title,
      body,
      ...toastSound('urgent'),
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
  },
  withdraw: (id) => {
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
  ipcMain.handle(
    'patch:agent-browser:owns',
    (_e, targetId: unknown) =>
      typeof targetId === 'string' && agentBrowser !== null && agentBrowser.owns(targetId),
  );
  ipcMain.on('patch:agent-browser:show', (e, payload: unknown) => {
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
  ipcMain.on('patch:agent-browser:hide', (_e, payload: unknown) => {
    const targetId = (payload as { targetId?: unknown }).targetId;
    if (agentBrowser && typeof targetId === 'string') agentBrowser.hide(targetId);
  });
  panelWidthFraction = loadPanelWidthFraction();
  ipcMain.on('patch:credential', (e, credential: unknown) => {
    if (e.sender !== mainWindow?.webContents) return;
    if (typeof credential !== 'string' || !/^[A-Za-z0-9._-]+$/.test(credential)) {
      throw new Error('patch:credential expects a credential');
    }
    loadFirstRun().updateCredential(app.getPath('userData'), credential);
  });
  ipcMain.on('patch:request-raise', () => {
    raiseMainWindow();
  });
  // The renderer owns the chat store, so it reports whether any agent is
  // working and main only swaps the menu-bar image.
  // The call a window holds, for the menu bar (tray-call.ts). A window that
  // goes away takes its call's entry with it.
  ipcMain.on('patch:call', (e, raw: unknown) => {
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
  ipcMain.on('patch:agent-working', (_e, working: unknown) => {
    if (typeof working !== 'boolean') {
      throw new Error('patch:agent-working expects a boolean');
    }
    setTrayWorking(working);
  });
  // In-app browser toolbar buttons (in-app-browser.ts / iab-preload.ts). Each
  // drives the single embedded browser controller; a stray message when nothing
  // is open is a no-op.
  ipcMain.on('patch:iab:back', () => inAppBrowser?.goBack());
  ipcMain.on('patch:iab:forward', () => inAppBrowser?.goForward());
  ipcMain.on('patch:iab:reload', () => inAppBrowser?.reload());
  ipcMain.on('patch:iab:open-external', () => inAppBrowser?.openExternal());
  ipcMain.on('patch:iab:close', () => inAppBrowser?.close());
  // The ONLY way the web panel opens: Patch itself asking to show a page
  // (spec/14 § Links and the web panel). A user-clicked link reaches the panel
  // by its own route (`will-navigate`, attachWindowLinkPolicy), not through
  // here. NO FALLBACK: a non-http(s) or unparseable URL is refused rather than
  // loaded.
  ipcMain.on('patch:panel:open', (_e, payload: { url?: string }) => {
    const win = getMainWindow();
    if (!win) return;
    const action = routeWindowOpen(String(payload?.url ?? ''));
    if (action.kind === 'external') openInAppBrowser(win, action.url);
  });
  // The renderer putting the panel away (spec/14 § Artifacts — the panel shows
  // the CURRENT chat's artifact, so opening a chat without one, or leaving the
  // chat route, closes it). Distinct from `patch:iab:close`, which is the
  // panel's own toolbar button; a close with nothing open is a no-op.
  ipcMain.on('patch:panel:close', () => inAppBrowser?.close());
  // The renderer reporting which chat its window has open; published for
  // Foreman (front-chat.ts). A malformed payload is refused loudly.
  ipcMain.on('patch:open-chat', (_e, payload: unknown) => {
    const chat = parseOpenChat(payload, Date.now());
    if (!chat) throw new Error(`patch:open-chat: malformed payload ${JSON.stringify(payload)}`);
    writeFrontChat(app.getPath('home'), chat);
  });
  // The divider is being dragged (spec/14 § Links and the web panel:
  // "drag-resizable like every other column"). Fires on every pointermove;
  // resizeTo moves the real views + pushes the inset immediately, and the
  // resulting share is persisted (debounced — see schedulePanelWidthSave).
  ipcMain.on('patch:panel:resize', (_e, payload: { width?: unknown }) => {
    if (typeof payload?.width !== 'number' || !inAppBrowser) return;
    inAppBrowser.resizeTo(payload.width);
    schedulePanelWidthSave(inAppBrowser.getWidthFraction());
  });
  // Double-click on the divider: back to the default share.
  ipcMain.on('patch:panel:reset-width', () => {
    if (!inAppBrowser) return;
    inAppBrowser.resetWidth();
    schedulePanelWidthSave(inAppBrowser.getWidthFraction());
  });
  ipcMain.handle('patch:notifications-off:get', () => notificationsMaster().isOff());
  ipcMain.handle('patch:notifications-off:set', (_e, off: unknown) => {
    if (typeof off !== 'boolean') throw new Error('patch:notifications-off:set expects a boolean');
    notificationsMaster().set(off);
  });
  ipcMain.on(
    'patch:notify',
    (
      _e,
      payload: {
        title: string;
        body: string;
        chatId?: string;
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
  ipcMain.on(
    'patch:notification-send-result',
    (_e, payload: { requestId?: unknown; ok?: unknown }) => {
      if (typeof payload?.requestId !== 'string' || typeof payload?.ok !== 'boolean') return;
      const resolve = pendingNotificationSends.get(payload.requestId);
      resolve?.(payload.ok);
    },
  );
  // spec/16 § Timers and alarms — every live timer, from the renderer's socket.
  ipcMain.on('patch:timers', (_e, timers: unknown) => {
    if (!Array.isArray(timers)) throw new Error('patch:timers expects an array of timers');
    timerRinger.update(timers as RingingTimer[]);
  });
  ipcMain.handle('patch:get-events', () => eventLog);
  ipcMain.handle('patch:meeting-detection:get-state', () => meetingDetectionState);
  // The lightbox's Copy image: Chromium's async clipboard rejects an image write
  // in the packaged app, so the renderer hands over PNG bytes to write natively.
  ipcMain.handle('patch:copy-image', (_e, png: unknown) => {
    if (!(png instanceof Uint8Array)) throw new Error('copy-image: expected PNG bytes');
    const img = nativeImage.createFromBuffer(Buffer.from(png));
    if (img.isEmpty()) throw new Error('copy-image: bytes are not a decodable image');
    clipboard.writeImage(img);
  });
  // A view_file card's "open file" / "open folder": the host reported where the
  // file sits on disk, and this runs on the host the host runs on. The
  // renderer only offers these when this Mac's own host owns the chat. A path
  // that is not absolute, or that no longer exists, throws back to the card.
  ipcMain.handle('patch:open-path', async (_e, payload: { path?: unknown; mode?: unknown }) => {
    const path = payload?.path;
    const mode = payload?.mode;
    if (typeof path !== 'string' || !isAbsolute(path)) {
      throw new Error('open-path: expected an absolute path');
    }
    if (mode !== 'file' && mode !== 'folder') throw new Error('open-path: mode is file or folder');
    if (!existsSync(path)) throw new Error(`open-path: ${path} no longer exists`);
    if (mode === 'folder') {
      shell.showItemInFolder(path);
      return;
    }
    const failure = await shell.openPath(path);
    if (failure !== '') throw new Error(`open-path: ${failure}`);
  });
  // spec/14 § New windows — the renderer's explicit "open in new window"
  // actions (lib/newWindow.ts), never a link the user clicked (those stay on
  // the `setWindowOpenHandler` deny-and-hand-to-browser path above). A
  // malformed payload is a no-op, matching `patch:panel:open`'s handling of a
  // bad URL — there is no user-supplied string here to refuse loudly over,
  // only a caller bug.
  ipcMain.on('patch:window:open', (_e, payload: { path?: string; size?: unknown }) => {
    const path = payload?.path;
    if (typeof path === 'string' && path.startsWith('/'))
      openChildWindow(path, parseWindowSize(payload?.size));
  });
}

/**
 * Provenance of this shell, written into `dist/build-info.json` by
 * scripts/write-build-info.cjs at build time (shipped via the `dist/**` glob).
 *
 * Absent means unknown provenance — reported as unknown to the panel, NOT treated
 * as current. We don't throw: refusing to launch over a missing metadata file
 * would be worse than saying "I don't know what build I am".
 */
interface DesktopBuildInfo {
  version: string;
  gitSha: string | null;
  builtAt: string | null;
  /** Whether the build was produced with a real signing identity. */
  signed: boolean;
}
function readDesktopBuildInfo(): DesktopBuildInfo {
  const path = join(__dirname, 'build-info.json');
  if (!existsSync(path)) {
    return { version: app.getVersion(), gitSha: null, builtAt: null, signed: false };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<DesktopBuildInfo>;
    return {
      version: parsed.version ?? app.getVersion(),
      gitSha: parsed.gitSha ?? null,
      builtAt: parsed.builtAt ?? null,
      signed: parsed.signed === true,
    };
  } catch {
    return { version: app.getVersion(), gitSha: null, builtAt: null, signed: false };
  }
}

/**
 * Whether the running bundle is really signed, asked of macOS itself. The
 * build-time `signed` flag in build-info.json is stamped BEFORE electron-builder
 * signs, and shipped as false for a correctly signed app — which made the
 * updater report 'adhoc-signed' and the web layer show a second banner. The
 * bundle on disk is the only source that cannot disagree with reality. Off
 * macOS (or unpackaged) there is no bundle signature, so the stamped flag stands.
 */
function isBundleDeveloperSigned(stamped: boolean): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged) return stamped;
  const bundle = join(process.execPath, '..', '..', '..');
  const probe = spawnSync('codesign', ['-dv', '--verbose=2', bundle], { encoding: 'utf8' });
  const out = `${probe.stdout ?? ''}${probe.stderr ?? ''}`;
  return !/Signature=adhoc/.test(out) && /Authority=/.test(out);
}

/** The feed electron-updater will poll, read from the shipped app-update.yml. */
function readFeedUrl(updateConfigPath: string): string | null {
  if (!existsSync(updateConfigPath)) return null;
  try {
    return /^\s*url:\s*(\S+)/m.exec(readFileSync(updateConfigPath, 'utf8'))?.[1] ?? null;
  } catch {
    return null;
  }
}

// Live updater state, owned by main and mirrored to the renderer panel.
let updaterState: UpdaterState | null = null;
const UPDATE_STATE_FILE = (): string => join(app.getPath('userData'), 'update-state.json');

/** Persist the durable slice so "last checked" survives a relaunch. */
function saveUpdaterState(): void {
  if (!updaterState) return;
  try {
    savePersisted(UPDATE_STATE_FILE(), persistedOf(updaterState), {
      writeFile: writeFileSync,
      rename: renameSync,
    });
  } catch (err) {
    // Losing the timestamp is not worth killing the app over, but it must be
    // visible rather than silent.
    console.error('[updater] failed to persist state', err);
  }
}

const UPDATE_LOG_FILE = (): string => join(app.getPath('userData'), 'update-log.jsonl');

/** Append to the persistent updater log (see updateLog.ts). Failure is loud, never fatal. */
function logUpdate(event: UpdateLogEvent, detail: string): void {
  try {
    appendUpdateLog(
      UPDATE_LOG_FILE(),
      updaterState?.currentVersion ?? app.getVersion(),
      event,
      detail,
      new Date().toISOString(),
      {
        readFile: (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null),
        writeFile: writeFileSync,
        rename: renameSync,
      },
    );
  } catch (err) {
    console.error('[updater] failed to write update log', err);
  }
}

/** Apply an event, persist, and push the new state to the panel. */
function applyUpdaterEvent(event: UpdaterEvent): void {
  if (!updaterState) return;
  updaterState = reduceUpdater(updaterState, event);
  switch (event.type) {
    case 'up-to-date':
      logUpdate('check', 'up to date');
      break;
    case 'available':
      logUpdate('available', event.version);
      break;
    case 'downloaded':
      logUpdate('downloaded', event.version);
      break;
    case 'error':
      logUpdate(event.kind === 'install' ? 'install-error' : 'check', `error: ${event.message}`);
      break;
    case 'check-started':
      break;
  }
  saveUpdaterState();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('patch:updater-state', updaterState);
  }
}

/** The module's updater state (test/smoke introspection). */
export function getUpdaterState(): UpdaterState | null {
  return updaterState;
}

/**
 * Install a downloaded update now — quits and relaunches. The only install path
 * in the shell, and it is reached ONLY by the user pressing Restart on the
 * pending-update banner (web/components/DesktopUpdateBanner). Nothing in here
 * fires on a timer.
 *
 * A refusal (Squirrel won't apply an update to an adhoc signature) lands on the
 * version panel as an error rather than disappearing.
 */
/** Squirrel.Mac's error since the last download; see `pendingError` in updater.ts. */
let errorSinceDownload: string | null = null;

const installUpdate = createInstaller({
  app: app as unknown as { isQuitting: boolean },
  autoUpdater,
  pendingError: () => errorSinceDownload,
  onError: (err) =>
    applyUpdaterEvent({
      type: 'error',
      kind: 'install',
      message: err.message,
      at: new Date().toISOString(),
    }),
  forceExit: () => {
    logUpdate('install-force-exit', 'the quit did not complete; exiting so the installer can run');
    const launched = activeLaunch;
    activeLaunch = null;
    globalShortcut.unregisterAll();
    tray?.destroy();
    const stopped = launched
      ? Promise.race([launched.stop(), new Promise<void>((resolve) => setTimeout(resolve, 5_000))])
      : Promise.resolve();
    void stopped
      .catch((err: unknown) => console.error('[patch] stopping the server failed', err))
      .finally(() => app.exit(0));
  },
});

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

function setupAutoUpdater(): void {
  const build = readDesktopBuildInfo();
  const updateConfig = join(process.resourcesPath, 'app-update.yml');
  const hasUpdateConfig = existsSync(updateConfig);
  // The feed is wherever the server this app uses publishes it — nothing is built
  // in (spec/05 § Desktop first run). A server only this Mac can see publishes none.
  const remembered =
    app.isPackaged && !process.env['PATCH_SERVER_URL']
      ? loadFirstRun().remembered(app.getPath('userData'))
      : null;
  const noFeedReason =
    remembered?.connection.mode === 'local'
      ? 'this app runs its own server on this Mac, which publishes no desktop build — install a newer Patch app to update'
      : null;
  const feedUrl =
    app.isPackaged && SERVER_URL && noFeedReason === null
      ? `${serverOrigin(SERVER_URL)}/api/desktop/`
      : null;

  // Establish — and REPORT — whether this build can update at all, instead of
  // returning early and leaving the app permanently, invisibly inert.
  const disabledReason = diagnoseUpdater({
    isPackaged: app.isPackaged,
    hasUpdateConfig,
    version: build.version,
    signed: isBundleDeveloperSigned(build.signed),
    noFeedReason,
    platform: process.platform,
    appImage: process.env['APPIMAGE'],
  });

  let persisted = emptyPersisted();
  try {
    const file = UPDATE_STATE_FILE();
    if (existsSync(file)) persisted = parsePersisted(readFileSync(file, 'utf8'));
  } catch {
    // Unreadable state file → "never checked", which is the truthful reading.
  }

  updaterState = initialUpdaterState({
    currentVersion: build.version,
    gitSha: build.gitSha,
    builtAt: build.builtAt,
    feedUrl: feedUrl ?? readFeedUrl(updateConfig),
    disabledReason,
    persisted,
  });

  logUpdate(
    'launch',
    updaterState.availableVersion ? `behind: ${updaterState.availableVersion} waiting` : 'current',
  );
  // The renderer reports what the banners said, since only it knows.
  ipcMain.on('patch:updater:log-banner', (_e, payload: { shown: boolean; text: string }) => {
    logUpdate(payload.shown ? 'prompt-shown' : 'prompt-cleared', payload.text);
    if (payload.shown) logUpdate('banner', payload.text);
  });

  // The panel reads state and drives checks/installs regardless of whether the
  // updater is functional — that's how the disabledReason reaches the user.
  ipcMain.handle('patch:updater:get-state', () => updaterState);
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
  ipcMain.handle('patch:system-presence', () => systemPresence.read());
  // Meeting mode: start/stop the system-audio tap and stream its PCM to the
  // renderer that asked. A tap left running by a renderer that reloaded is
  // replaced, not refused.
  ipcMain.handle('patch:system-audio:start', async (e) => {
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
  ipcMain.handle('patch:meeting-permissions', () =>
    process.platform === 'darwin' ? readMeetingPermissions(meetingPermissionDeps) : null,
  );
  ipcMain.handle('patch:meeting-permission:request', (_e, kind: MeetingPermissionKind) =>
    requestMeetingPermission(kind, meetingPermissionDeps),
  );
  ipcMain.on('patch:system-audio:stop', () => systemAudio.stop());
  // What a call's audio ran on (microphone, output, processing), for tracing a call that misbehaved.
  ipcMain.on('patch:call-audio', (_e, detail: unknown) => {
    if (typeof detail === 'string') uiLog('call-audio', detail.slice(0, 600));
  });
  // Meeting mode, opt-in: raw lanes saved to userData/meeting-recordings/<time>/
  // so the system-audio level and the echo canceller can be checked.
  let recorder: MeetingRecorder | null = null;
  ipcMain.on('patch:meeting-recording:chunk', (_e, lane: string, pcm: Uint8Array) => {
    recorder ??= new MeetingRecorder(
      join(
        app.getPath('userData'),
        'meeting-recordings',
        new Date().toISOString().replace(/[:.]/g, '-'),
      ),
    );
    recorder.append(lane, Buffer.from(pcm));
  });
  ipcMain.handle('patch:meeting-recording:end', () => {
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
  ipcMain.on('patch:meeting-speakers:start', (e) => {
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
  ipcMain.on('patch:meeting-speakers:stop', endSpeakers);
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
  ipcMain.handle('patch:local-stt:status', () => localStt.status());
  ipcMain.handle('patch:local-stt:download', (e) =>
    localStt.download((p) => {
      if (!e.sender.isDestroyed()) e.sender.send('patch:local-stt:progress', p);
    }),
  );
  ipcMain.handle('patch:local-stt:start', (e) => {
    const sender = e.sender;
    localStt.start((ev) => {
      if (!sender.isDestroyed()) sender.send('patch:local-stt:event', ev);
    });
  });
  ipcMain.on('patch:local-stt:pcm', (_e, pcm: unknown) => {
    if (pcm instanceof Int16Array) localStt.push(pcm);
  });
  ipcMain.handle('patch:local-stt:finish', () => localStt.finish());
  // A direct call's speech to text (spec/07 § Direct calls): one utterance, read once.
  ipcMain.handle('patch:local-stt:read', (_e, pcm: unknown) => {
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
  ipcMain.handle('patch:local-tts:status', () => localTts.status());
  ipcMain.handle('patch:local-tts:download', (e) =>
    localTts.download((p) => {
      if (!e.sender.isDestroyed()) e.sender.send('patch:local-tts:progress', p);
    }),
  );
  ipcMain.handle('patch:local-tts:speak', (_e, text: unknown, voice: unknown, speed: unknown) => {
    if (typeof text !== 'string' || typeof voice !== 'string' || typeof speed !== 'number') {
      throw new Error('speak takes text, a voice and a speed');
    }
    return localTts.speak(text, voice, speed);
  });
  const warmKokoro = (): void => {
    localTts.warm().catch((err: Error) => console.error(`Kokoro warm-up failed: ${err.message}`));
  };
  warmKokoro();
  setInterval(warmKokoro, KOKORO_WARM_INTERVAL_MS).unref();
  ipcMain.on('patch:local-stt:cancel', () => localStt.cancel());
  // The welcome page's notifications step: macOS asks when an app first posts
  // one, so this posts it, once per device, at the moment the page explains why.
  const notificationAskedFile = (): string =>
    join(app.getPath('userData'), 'notification-permission-asked.json');
  // Whether macOS has been asked already, so going back to the step (or running
  // setup again) shows it done rather than offering to ask a second time.
  ipcMain.handle('patch:notifications:asked', () => existsSync(notificationAskedFile()));
  ipcMain.handle('patch:notifications:ask', () => {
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
  // spec/05 § Keep running — the welcome step and Settings read and change the
  // same choices the tray menu shows. Refused when this computer does not run
  // Patch itself: there is nothing to keep running.
  ipcMain.handle('patch:keep-running:get', () => {
    if (!keepRunning) throw new Error('This computer does not run Patch itself');
    return keepRunning.state();
  });
  ipcMain.handle('patch:keep-running:set', (_e, patch: unknown) => {
    if (!keepRunning) throw new Error('This computer does not run Patch itself');
    return setKeepRunning(
      keepRunning,
      (patch ?? {}) as { openAtLogin?: boolean; keepAwake?: boolean },
    );
  });
  // spec/11 § Server on a Mac — Settings → Hosts turns the server off. The agent
  // stops and stays off until the app is opened again; quitting never does this.
  ipcMain.handle('patch:local-server:turn-off', async () => {
    if (!keepRunning || process.platform !== 'darwin')
      throw new Error('This computer does not run the Patch server as a service');
    await loadFirstRun().turnOffLocalServer(app.getPath('home'), app.getPath('userData'));
    // The host on this Mac goes with it, for real: a host left running with no
    // server only looks like a working Patch that has stopped answering.
    if (localHostStatus(app.getPath('home')).installed) {
      await localHostProcess().stop({ keepOff: true });
    }
  });
  ipcMain.handle('patch:local-host:status', () => localHostStatus(app.getPath('home')));
  // Restart host: kill the host process on this computer and start a fresh one.
  // The way back from a host that hung, with no terminal and no log-out.
  ipcMain.handle('patch:local-host:restart', async () => {
    if (!localHostStatus(app.getPath('home')).installed) {
      throw new Error('This computer does not run a Patch host.');
    }
    await localHostProcess().restart();
  });
  ipcMain.handle('patch:local-host:default-name', () => friendlyComputerName());
  // The page states this computer's identity on every connect (spec/10 § Surface
  // linking). Synchronous: the preload needs it before the page's first frame.
  ipcMain.on('patch:device-identity', (e) => {
    try {
      e.returnValue = { deviceId: machineId(), deviceName: friendlyComputerName() };
    } catch (err) {
      e.returnValue = { error: (err as Error).message };
    }
  });
  ipcMain.handle('patch:local-host:install', (_e, payload: { code?: unknown; name?: unknown }) =>
    installLocalHost({
      serverUrl: serverOrigin(SERVER_URL),
      code: typeof payload?.code === 'string' ? payload.code : '',
      name:
        typeof payload?.name === 'string' && payload.name.trim() ? payload.name.trim() : undefined,
      home: app.getPath('home'),
    }),
  );
  ipcMain.handle('patch:updater:check', async () => {
    await checkForUpdates();
    return updaterState;
  });
  // A deploy just landed (the SPA saw a new bundle hash on `auth.ok` — see
  // web/lib/liveUpdate.ts). Check the feed NOW rather than waiting up to an hour
  // for the interval, so the banner appears promptly. Downloading is all that
  // follows; installing waits for the user.
  ipcMain.on('patch:updater:check-now', () => {
    void checkForUpdates();
  });

  // The banner's Restart button. This is the ONLY way a running shell quits for
  // an update; everything else waits for an ordinary quit
  // (autoInstallOnAppQuit, left at its default true).
  ipcMain.on('patch:updater:install', () => {
    logUpdate('install-requested', updaterState?.availableVersion ?? 'none staged');
    // Installs exactly what is already downloaded — no fresh check, no waiting
    // for a newer build — so pressing it restarts now, never minutes later.
    installUpdate(updaterState as UpdaterState);
  });

  // An unusable updater is wired for reporting but never asked to check — calling
  // checkForUpdates without app-update.yml just ENOENT-rejects on every launch,
  // and without a feed it would poll the build's placeholder.
  if (!shouldPollFeed({ hasUpdateConfig, feedUrl }) || feedUrl === null) return;

  autoUpdater.logger = createFileLogger(join(app.getPath('userData'), 'updater.log'));
  autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl, channel: 'latest' });
  autoUpdater.autoDownload = true;
  autoUpdater.on('update-available', (info: { version: string }) => {
    logDesktopEvent({ type: 'auto-update:available' });
    applyUpdaterEvent({ type: 'available', version: info.version, at: new Date().toISOString() });
  });
  autoUpdater.on('update-not-available', () => {
    applyUpdaterEvent({ type: 'up-to-date', at: new Date().toISOString() });
  });
  autoUpdater.on('update-downloaded', (info: { version: string }) => {
    logDesktopEvent({ type: 'auto-update:downloaded' });
    errorSinceDownload = null;
    applyUpdaterEvent({ type: 'downloaded', version: info.version, at: new Date().toISOString() });
    // The update is now staged on disk, and that is ALL that happens here.
    //
    // This used to call installUpdate() — quit the app, swap the bundle, come
    // back ~75 seconds later, whatever you were in the middle of. No other
    // Squirrel app does that: Chrome, VS Code, Slack and Discord all download
    // quietly and wait to be asked. Being ambushed by your own editor vanishing
    // is worse than running an hour-old build, and it is much worse once other
    // people use the app.
    //
    // Two things take its place, neither of them an interruption:
    //   - electron-updater's `autoInstallOnAppQuit` (default true, never
    //     overridden here) applies it the next time the shell quits anyway;
    //   - `staleSince` ages, and the banner escalates — see updateUrgency.
    // The user presses Restart when it suits them, or quits one evening and
    // gets it for free.
  });
  // Squirrel.Mac's own failures — not a background check that hit a network
  // blip — are the ones that mean the downloaded update will not install.
  // Squirrel.Mac exists only on macOS; on Linux electron-updater swaps the AppImage itself.
  if (process.platform === 'darwin') {
    squirrel.on('error', (err: Error) => {
      errorSinceDownload = err.message;
    });
  }
  autoUpdater.on('error', (err: Error) => {
    // Surfaced verbatim to the panel. This is the path that used to swallow the
    // "Could not get code signature" failure on an adhoc-signed build.
    applyUpdaterEvent({
      type: 'error',
      kind: 'check',
      message: err.message,
      at: new Date().toISOString(),
    });
  });

  void checkForUpdates();
  // The shell is a tray app that stays running for days, so a launch-only check
  // left a published update unnoticed until the next restart — which could be
  // weeks. Re-check hourly so a deploy reaches it without the user asking.
  setInterval(() => void checkForUpdates(), UPDATE_CHECK_INTERVAL_MS);
}

/** How often a running shell re-checks the update feed. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Run a check, recording the outcome either way. Exported so the panel's
 * "Check now" and the boot check share one path.
 */
let checkRunner: (() => Promise<void>) | null = null;

export async function checkForUpdates(): Promise<void> {
  if (!updaterState) return;
  // Every check MUST record an outcome. electron-updater reports results through
  // events, and when it is inert (no app-update.yml, updates disabled) it can
  // resolve having emitted nothing at all — leaving `lastCheckedAt` untouched, so
  // "Check now" would appear to do nothing and the panel would keep showing a
  // stale previous result. Caught by the real-Electron smoke. NO FALLBACK to a
  // cheerful "up to date": if nothing answered, say so. The runner also bounds
  // the check in time and joins overlapping calls (see createCheckRunner).
  let before: string | null = null;
  checkRunner ??= createCheckRunner({
    start: () => {
      before = updaterState?.lastCheckedAt ?? null;
      applyUpdaterEvent({ type: 'check-started' });
    },
    record: applyUpdaterEvent,
    check: () => autoUpdater.checkForUpdates(),
    hasOutcomeSinceStart: () => updaterState?.lastCheckedAt !== before,
    silentReason: () => updaterState?.disabledReason ?? null,
  });
  await checkRunner();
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
  void window.loadFile(join(__dirname, 'setup.html'), offerMove ? { hash: 'move' } : {});
  let pending: ((c: SetupChoice) => void) | null = null;
  let pendingMove: ((yes: boolean) => void) | null = null;
  const onChoose = (event: { sender: unknown }, choice: SetupChoice): void => {
    if (event.sender !== window.webContents) return;
    pending?.(choice);
    pending = null;
  };
  const onMove = (event: { sender: unknown }, yes: unknown): void => {
    if (event.sender !== window.webContents) return;
    pendingMove?.(yes === true);
    pendingMove = null;
  };
  ipcMain.on('patch:setup:choose', onChoose as never);
  ipcMain.handle('patch:setup:default-name', (event) =>
    event.sender === window.webContents ? friendlyComputerName() : '',
  );
  ipcMain.on('patch:setup:move', onMove as never);
  window.once('closed', () => {
    ipcMain.removeListener('patch:setup:choose', onChoose as never);
    ipcMain.removeHandler('patch:setup:default-name');
    ipcMain.removeListener('patch:setup:move', onMove as never);
  });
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

/**
 * Work out which server this app talks to (spec/05 § Desktop first run): the
 * remembered one, or the answer to the first-run question. Sets SERVER_URL and
 * the credential-carrying first page, or quits if the question is closed
 * unanswered. A developer run (`pnpm dev`, or PATCH_SERVER_URL) skips all of it.
 */
async function resolveServer(): Promise<'ready' | 'stop'> {
  if (process.env['PATCH_SERVER_URL'] || !app.isPackaged) return 'ready';
  const firstRun = loadFirstRun();
  const userData = app.getPath('userData');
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
    if (
      shouldOfferMove({
        platform: process.platform,
        packaged: app.isPackaged,
        quiet: QUIET !== null,
        inApplications: process.platform === 'darwin' && app.isInApplicationsFolder(),
        firstRun: firstRun.remembered(userData) === null,
      })
    ) {
      setup = openSetup(true);
      if (await offerMoveToApplications(setup.ui)) return 'stop';
    }
    console.log('[patch] start: bringing up the server');
    const launched = await firstRun.launch({
      userData,
      home: app.getPath('home'),
      resources: process.resourcesPath,
      execPath: process.execPath,
      relayUrl: process.env['PATCH_RELAY_URL'] ?? DEFAULT_RELAY_URL,
      label: friendlyComputerName(),
      deviceId: machineId(),
      ui,
      installHost: (origin, code, name) =>
        installLocalHost({ serverUrl: origin, code, name, home: app.getPath('home') }),
      hostInstalled: () => localHostStatus(app.getPath('home')).installed,
    });
    activeLaunch = launched;
    console.log(`[patch] start: ${launched.mode} server at ${new URL(launched.appUrl).origin}`);
    // A computer that joined an existing Patch always runs a host too, so it
    // has something to keep running as well (spec/05 § Keep running).
    const runsHost =
      launched.installedHost === true || localHostStatus(app.getPath('home')).installed;
    if (launched.mode === 'local' || runsHost) {
      startKeepRunning(userData, launched.mode === 'local');
    }
    if (launched.mode === 'local') {
      // A first run has only just installed and started the host; restarting it
      // while it connects would be the very hang this exists to cure.
      if (!launched.firstRun) {
        const url = new URL(launched.appUrl);
        const credential = new URLSearchParams(url.hash.slice(1)).get('credential');
        if (credential === null) throw new Error('The local server launch carried no credential.');
        ensureLocalHost(credential, url.origin);
      }
    }
    // A first run goes on to the welcome steps: AI sign-in, defaults, phone.
    initialUrl = launched.firstRun
      ? firstRun.welcomeUrl(launched.appUrl, launched.mode)
      : launched.appUrl;
    const base = new URL(launched.appUrl);
    base.hash = '';
    SERVER_URL = base.toString();
    void showServerVersionInAbout(serverOrigin(SERVER_URL));
  } catch (err) {
    // A remembered connection that cannot be brought up, or a damaged file: say
    // so and stop. Carrying on with no server would be a window with nothing in it.
    // In the log too: the dialog is all a person sees, and nothing else records it.
    console.error('[patch] could not start:', err instanceof Error ? err.message : String(err));
    dialog.showErrorBox('Patch could not start', err instanceof Error ? err.message : String(err));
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
  loadFirstRun().forgetConnection(app.getPath('userData'));
  app.relaunch();
  app.quit();
}

/** A server a browser can reach, for Help → Patch on the web; nothing for one only this Mac can see. */
function webUrlForHelp(): string | undefined {
  if (!SERVER_URL) return undefined;
  const host = new URL(SERVER_URL).hostname;
  return host === '127.0.0.1' || host === 'localhost' ? undefined : SERVER_URL;
}

export function bootstrap(): void {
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
  app.on('second-instance', () => {
    void app.whenReady().then(() => {
      const win = ensureMainWindow();
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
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
          openExternal: (url) => void shell.openExternal(url),
          switchServer: () => void switchServer(),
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
      // NO FALLBACK: a browser that cannot listen says so; the host then fails loudly too.
      await agentBrowser.start().catch((err: unknown) => {
        console.error('[patch] agent browser: could not start', err);
        agentBrowser = null;
      });
    }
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
    startServerLostWatch();
    startHostWatchdog();
    setupAutoUpdater();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
      else mainWindow?.show();
    });
  });

  app.on('before-quit', () => {
    (app as unknown as { isQuitting: boolean }).isQuitting = true;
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
    keepRunning?.stop();
    systemAudio.stop();
    stopMicWatch?.();
    tray?.destroy();
    // The server this Mac runs for itself (or the bridge to a relayed one) stops
    // with the app; quitting waits for it so the port is free next time.
    // Quitting ends the host process on this computer too (it is a service of its
    // own, so it would otherwise outlive the app); opening Patch starts a fresh one.
    const hostStopped =
      activeLaunch?.mode === 'local' && localHostStatus(app.getPath('home')).installed
        ? localHostProcess()
            .stop()
            .catch((err: unknown) => console.error('[patch] stopping the host failed', err))
        : Promise.resolve();
    if (activeLaunch) {
      e.preventDefault();
      const launched = activeLaunch;
      activeLaunch = null;
      // Exit, not quit again: everything this handler cleans up is done, and a
      // second app.quit() issued while this one is still unwinding is ignored.
      // A stop that resolves at once (a remembered remote server has nothing to
      // stop) lands exactly there, and the app hung with no window, never exiting.
      void Promise.all([
        hostStopped,
        launched
          .stop()
          .catch((err: unknown) => console.error('[patch] stopping the server failed', err)),
      ]).finally(() => app.exit(0));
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
