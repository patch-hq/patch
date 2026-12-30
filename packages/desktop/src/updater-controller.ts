// The shell's updater, wired: electron-updater and Squirrel.Mac on one side, the
// banner and the Settings panel on the other. updater.ts holds the state machine.
//
// Each version is handed to Squirrel once, and only after the signed release has
// vouched for the downloaded file (updater.ts downloadVerifiedUpdate). A check reads the
// feed and stages only when the feed names a version that is not already staged or staging;
// every hand-over spawns an installer and replaces the staged bundle, so
// repeating it while an install runs destroys the bundle being copied.

import { app, autoUpdater as squirrel, BrowserWindow } from 'electron';
import type { IpcRegistry } from './ipc-registry';
import { autoUpdater } from 'electron-updater';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFirstRun } from './first-run-api';
import { serverOrigin } from './local-host';
import { createFileLogger } from './stdio-guard';
import {
  conciseReason,
  createCheckRunner,
  diagnoseUpdater,
  APP_DESCRIPTION,
  debName,
  downloadVerifiedUpdate,
  fetchReleaseFile,
  emptyPersisted,
  fetchRelease,
  initialUpdaterState,
  parsePersisted,
  persistedOf,
  reduceUpdater,
  savePersisted,
  shouldPollFeed,
  type UpdaterEvent,
  type UpdaterState,
} from './updater';
import { appendUpdateLog, type UpdateLogEvent } from './updateLog';
import { shouldApplyWhileIdle, type WebBundleSync } from './web-bundle/sync';

/** A tray app runs for days; re-check hourly so a deploy reaches it without anyone asking. */
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** How often a staged web bundle is considered for applying while nobody is looking. */
const IDLE_APPLY_INTERVAL_MS = 60_000;

export interface UpdaterDeps {
  ipc: IpcRegistry;
  /** The server this app is connected to, or '' while it has none. */
  serverUrl: string;
  /** Whether that server is the one this app runs on this computer. */
  ownServer: boolean;
  /**
   * Puts the "Patch is updating" window up for a restart into this version, before the
   * app quits. Returns what takes it down again if the restart does not go ahead.
   */
  showUpdating(version: string): () => void;
  /**
   * The app's own screens, when it takes them from a server (spec/05 § Desktop web
   * bundle); absent when it runs its own server (the app carries that release) or
   * is a developer run loading a dev server.
   */
  webBundle?: {
    sync: WebBundleSync;
    /** Run the staged bundle from now on and reload the windows onto it; false when none is staged. */
    applyAndReload(): boolean;
    /** Run the staged bundle from the next launch, leaving open windows as they are. */
    applyForNextLaunch(): void;
    /** A call is live in some window. */
    inCall(): boolean;
  };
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

let state: UpdaterState | null = null;
/** The version handed to Squirrel, staged or still staging. */
let handedOver: string | null = null;
/** Per window: since when its page has been behind the server. */
const pageStaleSince = new Map<number, string>();
let runCheck: (() => Promise<void>) | null = null;

const stateFile = (): string => join(app.getPath('userData'), 'update-state.json');
const logFile = (): string => join(app.getPath('userData'), 'update-log.jsonl');

/** The version staged by an earlier run, as the state file remembers it, or null. */
export function stagedVersion(): string | null {
  try {
    return existsSync(stateFile())
      ? parsePersisted(readFileSync(stateFile(), 'utf8')).availableVersion
      : null;
  } catch {
    return null;
  }
}

/** The version this copy is. */
export function runningVersion(): string {
  return readDesktopBuildInfo().version;
}

export function getUpdaterState(): UpdaterState | null {
  return state;
}

export function logUpdate(event: UpdateLogEvent, detail: string): void {
  try {
    appendUpdateLog(
      logFile(),
      state?.currentVersion ?? app.getVersion(),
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

function apply(event: UpdaterEvent): void {
  if (!state) return;
  const before = state.restart;
  state = reduceUpdater(state, event);
  if (event.type === 'error') {
    logUpdate(event.kind === 'install' ? 'install-error' : 'check', `error: ${event.message}`);
  } else if (event.type === 'up-to-date') {
    logUpdate('check', 'up to date');
  } else if (event.type === 'available' || event.type === 'downloaded') {
    logUpdate(event.type, event.version);
  }
  if (state.restart !== before) logUpdate('restart', `${before} -> ${state.restart}`);
  try {
    savePersisted(stateFile(), persistedOf(state), {
      writeFile: writeFileSync,
      rename: renameSync,
    });
  } catch (err) {
    console.error('[updater] failed to persist state', err);
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('patch:updater-state', state);
  }
}

function now(): string {
  return new Date().toISOString();
}

export function checkForUpdates(): Promise<void> {
  return runCheck ? runCheck() : Promise.resolve();
}

async function restart(deps: UpdaterDeps): Promise<void> {
  if (!state || state.installing) return;
  logUpdate('install-requested', state.availableVersion ?? 'none staged');
  if (!state.downloaded) {
    // No new app build is staged: what is waiting is the web bundle, which runs without a relaunch.
    if (deps.webBundle?.applyAndReload()) {
      apply({ type: 'page-stale', since: null });
      logUpdate('bundle-applied', 'restart pressed');
      return;
    }
    apply({ type: 'error', kind: 'install', message: 'nothing is staged to install', at: now() });
    return;
  }
  // The relaunched app runs the newer of the screens it carries and this bundle.
  deps.webBundle?.applyForNextLaunch();
  apply({ type: 'installing' });
  (app as unknown as { isQuitting: boolean }).isQuitting = true;
  let closeWindow = (): void => undefined;
  try {
    closeWindow = deps.showUpdating(state.availableVersion ?? '');
    autoUpdater.quitAndInstall(false, true);
  } catch (err) {
    closeWindow();
    (app as unknown as { isQuitting: boolean }).isQuitting = false;
    apply({
      type: 'error',
      kind: 'install',
      message: conciseReason((err as Error).message),
      at: now(),
    });
  }
}

function readPackageType(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
}

export function startUpdater(deps: UpdaterDeps): void {
  const build = readDesktopBuildInfo();
  const updateConfig = join(process.resourcesPath, 'app-update.yml');
  const hasUpdateConfig = existsSync(updateConfig);
  // The feed is wherever the server this app uses publishes it; nothing is built
  // in (spec/05 § Desktop first run). A server only this Mac can see publishes none.
  const noFeedReason = deps.ownServer
    ? 'this app runs its own server on this Mac, which publishes no desktop build — install a newer Patch app to update'
    : null;
  const origin = deps.serverUrl ? serverOrigin(deps.serverUrl) : null;
  const packageType = readPackageType(join(process.resourcesPath, 'package-type'));
  const feedUrl =
    app.isPackaged && origin && noFeedReason === null ? `${origin}/api/desktop/` : null;

  let persisted = emptyPersisted();
  try {
    if (existsSync(stateFile())) persisted = parsePersisted(readFileSync(stateFile(), 'utf8'));
  } catch {
    // Unreadable state file reads as "never checked", which is the truthful reading.
  }
  state = initialUpdaterState({
    currentVersion: build.version,
    gitSha: build.gitSha,
    builtAt: build.builtAt,
    feedUrl: feedUrl ?? readFeedUrl(updateConfig),
    disabledReason: diagnoseUpdater({
      isPackaged: app.isPackaged,
      hasUpdateConfig,
      version: build.version,
      signed: isBundleDeveloperSigned(build.signed),
      noFeedReason,
      platform: process.platform,
      appImage: process.env['APPIMAGE'],
      packageType,
    }),
    persisted,
  });
  logUpdate(
    'launch',
    state.availableVersion ? `behind: ${state.availableVersion} waiting` : 'current',
  );

  // The renderer reports what the banners said, since only it knows.
  deps.ipc.on(
    'patch:updater:log-banner',
    'app',
    (_e, payload: { shown: boolean; text: string }) => {
      logUpdate(payload.shown ? 'prompt-shown' : 'prompt-cleared', payload.text);
      if (payload.shown) logUpdate('banner', payload.text);
    },
  );
  deps.ipc.handle('patch:updater:get-state', 'app', () => state);
  deps.ipc.handle('patch:updater:check', 'app', async () => {
    await checkForUpdates();
    return state;
  });
  deps.ipc.on('patch:updater:install', 'app', () => void restart(deps));
  // A window reports whether its page is behind the server, and again when that changes.
  deps.ipc.on('patch:updater:page-stale', 'app', (e, since: string | null) => {
    // An app that carries its screens decides for itself what is staged; the page only says the server has moved.
    if (deps.webBundle) {
      if (since !== null) void checkForUpdates();
      return;
    }
    const id = e.sender.id;
    if (since === null) pageStaleSince.delete(id);
    else {
      if (!pageStaleSince.has(id)) e.sender.once('destroyed', () => pageStaleSince.delete(id));
      pageStaleSince.set(id, since);
    }
    const earliest = [...pageStaleSince.values()].sort()[0] ?? null;
    apply({ type: 'page-stale', since: earliest });
    if (earliest !== null) void checkForUpdates();
  });
  // Pages before 1.1.2901 say "a deploy landed" this way, with no state to carry.
  deps.ipc.on('patch:updater:check-now', 'app', () => void checkForUpdates());
  // The server refused this page's bundle as too old (spec/05 § Desktop web bundle): fetch the
  // server's, run it, and reload. Says plainly when there is nothing newer to run.
  deps.ipc.handle('patch:web-bundle:update', 'app', async () => {
    if (!deps.webBundle) throw new Error('this app takes its screens from no server');
    await deps.webBundle.sync.check();
    if (!deps.webBundle.applyAndReload()) return 'current';
    apply({ type: 'page-stale', since: null });
    logUpdate('bundle-applied', 'the server refused the running bundle as too old');
    return 'applied';
  });

  runCheck = createCheckRunner({
    start: () => apply({ type: 'check-started' }),
    record: apply,
    check: async () => {
      let bundleError: unknown = null;
      if (deps.webBundle) {
        try {
          await deps.webBundle.sync.check();
        } catch (err) {
          bundleError = err;
        }
        const staged = deps.webBundle.sync.staged();
        if (staged) logUpdate('bundle-staged', staged.version);
        apply({ type: 'page-stale', since: staged ? (state?.staleSince ?? now()) : null });
      }
      if (!shouldPollFeed({ hasUpdateConfig, feedUrl }) || origin === null) {
        // No feed for the app's own build: the screens are all there is to check, and they were.
        if (deps.webBundle) {
          if (bundleError) throw bundleError;
          apply({ type: 'up-to-date', at: now() });
          return;
        }
        throw new Error(state?.disabledReason ?? 'this app has no server to take updates from');
      }
      await autoUpdater.checkForUpdates();
      // The failure stays a failure: recorded as this check's error, never a quiet "up to date".
      if (bundleError) throw bundleError;
    },
    hasOutcomeSinceStart: () => state?.checking === false,
  });
  // The app's own build comes from the feed; its screens come from the server directly (below), so a
  // build with no feed still keeps its screens current.
  const feedLive = shouldPollFeed({ hasUpdateConfig, feedUrl }) && feedUrl !== null;
  if (feedLive && origin !== null) {
    autoUpdater.logger = createFileLogger(join(app.getPath('userData'), 'updater.log'));
    autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl, channel: 'latest' });
    autoUpdater.autoDownload = false;
    const verifier = loadFirstRun();
    // electron-updater reports its own failures through 'error'; this is the last one it reported.
    let feedError: Error | null = null;
    // Only Squirrel's own event means quitting installs; Linux has no Squirrel.
    const staged = (): void => {
      if (handedOver !== null) apply({ type: 'downloaded', version: handedOver, at: now() });
    };
    if (process.platform === 'darwin') squirrel.on('update-downloaded', staged);
    autoUpdater.on('update-available', (info: { version: string }) => {
      // An app installed from the .deb is never replaced by Patch: it says what is new and where it is.
      if (packageType === 'deb' && !process.env['APPIMAGE']) {
        apply({
          type: 'available',
          version: info.version,
          at: now(),
          downloadUrl: `${origin}/api/desktop/${debName(info.version)}`,
        });
        return;
      }
      apply({ type: 'available', version: info.version, at: now() });
      if (handedOver === info.version) return;
      handedOver = info.version;
      downloadVerifiedUpdate({
        release: () => fetchRelease(origin, verifier, fetch),
        description: () => fetchReleaseFile(origin, APP_DESCRIPTION, fetch),
        verifier,
        running: app.getVersion(),
        download: async () => {
          // While this is off electron-updater hands a download to nothing: not to Squirrel,
          // not to its install on quit. It goes back on below, for a verified file only.
          autoUpdater.autoInstallOnAppQuit = false;
          return (await autoUpdater.downloadUpdate())[0]!;
        },
      }).then(
        () => {
          autoUpdater.autoInstallOnAppQuit = true;
          // What electron-updater would have done at the end of the download: Squirrel
          // fetches the zip and stages it; the AppImage is installed by the next quit.
          if (process.platform === 'darwin') squirrel.checkForUpdates();
          else {
            (autoUpdater as unknown as { addQuitHandler(): void }).addQuitHandler();
            staged();
          }
        },
        (err: Error) => {
          if (err === feedError) return;
          handedOver = null;
          apply({ type: 'error', kind: 'check', message: err.message, at: now() });
        },
      );
    });
    autoUpdater.on('update-not-available', () => apply({ type: 'up-to-date', at: now() }));
    autoUpdater.on('error', (err: Error) => {
      feedError = err;
      // A failure while staging is retried by the next check; once staged, an
      // error is only about a check and must not hand the same version over again.
      if (!state?.downloaded) handedOver = null;
      apply({ type: 'error', kind: 'check', message: err.message, at: now() });
    });
  }

  if (!feedLive && !deps.webBundle) return;
  void checkForUpdates();
  setInterval(() => void checkForUpdates(), CHECK_INTERVAL_MS);
  const web = deps.webBundle;
  if (web) {
    // The one Update automatically switch decides whether a staged bundle runs by itself.
    setInterval(() => {
      const idle = shouldApplyWhileIdle({
        autoUpdate: web.sync.autoUpdate,
        staged: web.sync.staged() !== null,
        inCall: web.inCall(),
        windows: BrowserWindow.getAllWindows().map((w) => ({
          visible: w.isVisible(),
          focused: w.isFocused(),
        })),
      });
      if (idle && web.applyAndReload()) {
        apply({ type: 'page-stale', since: null });
        logUpdate('bundle-applied', 'while idle, auto-update on');
      }
    }, IDLE_APPLY_INTERVAL_MS);
  }
}
