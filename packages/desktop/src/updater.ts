// Desktop shell auto-update state (spec/11 § Version reporting, § One update switch).
//
// The shell is the one owner of "is there something to restart for on this
// machine". It folds two facts into one `restart` state that the banner only
// displays: its own build staged by Squirrel, and a newer, complete web bundle
// downloaded and waiting (spec/05 § Desktop web bundle). Nothing is shown while
// either is still downloading.
//
// Every outcome is recorded and reportable, failure included: "I checked and
// there is nothing new" and "I could not check" never look the same.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ReleaseManifest, ReleaseVerifier } from './first-run-api';

/** What the panel renders. Serialisable — crosses the IPC boundary as-is. */
export interface UpdaterState {
  /** Version of the running shell. */
  currentVersion: string;
  /** Short git sha the running shell was built from, or null if unstamped. */
  gitSha: string | null;
  /** ISO instant the running shell was built, or null if unstamped. */
  builtAt: string | null;
  /** The feed being polled, or null when updates are not configured at all. */
  feedUrl: string | null;
  /**
   * Why the updater is inert, when it is. Non-null here is the honest answer to
   * "why does this never find updates?" — the question the old build couldn't
   * answer. null means the updater is live.
   */
  disabledReason: string | null;
  /** ISO instant the last check COMPLETED (persisted across launches). */
  lastCheckedAt: string | null;
  /** Outcome of the last completed check. */
  lastResult: 'up-to-date' | 'update-available' | 'downloaded' | 'error' | null;
  /** Failure detail when lastResult is 'error'. Surfaced verbatim, never swallowed. */
  lastError: string | null;
  /**
   * What lastError was about. A failed CHECK leaves a downloaded update fully
   * installable, so the Restart banner must stay quiet about it; a failed
   * INSTALL is the one that banner has to show. Not persisted: an install
   * failure does not survive the relaunch that ends it.
   */
  lastErrorKind: 'check' | 'install' | null;
  /** Version offered by the feed, when newer than current. */
  availableVersion: string | null;
  /**
   * Where the offered version is downloaded by hand, for an app that does not install updates
   * itself (the .deb): the server's own copy. null when the app updates itself, or nothing is offered.
   */
  downloadUrl: string | null;
  /** True once Squirrel has staged the update, so quitting installs it. */
  downloaded: boolean;
  /**
   * ISO instant this shell FIRST learned it was behind the feed, and has been
   * behind ever since. Cleared only by actually installing.
   *
   * Deliberately not "when the current download finished": Patch ships ~20
   * times a day, so a per-download clock is reset by the next deploy and can
   * never age past a few minutes. The thing worth measuring — the thing the
   * banner escalates on — is how long you have been running a build older than
   * what is published, across however many versions have gone by.
   */
  staleSince: string | null;
  /** True while a check is in flight. */
  checking: boolean;
  /** A newer web bundle has been downloaded whole and waits for a restart to run. */
  pageStale: boolean;
  /** Restart was pressed and the quit is under way. */
  installing: boolean;
  /** What the one banner shows; derived from the facts above by `restartOf`. */
  restart: RestartState;
}

/**
 * Whether there is something to restart for on this machine, and how far along it is.
 *   none        nothing has fully arrived; a download in flight shows nothing
 *   ready       Restart finishes the update: relaunch into the staged build, or run the new web bundle
 *   installing  Restart was pressed
 *   failed      the install was refused
 */
export type RestartState = 'none' | 'ready' | 'installing' | 'failed';

export function restartOf(s: UpdaterState): RestartState {
  if (s.installing) return 'installing';
  if (s.lastResult === 'error' && s.lastErrorKind === 'install') return 'failed';
  if (s.downloaded) return 'ready';
  return s.pageStale ? 'ready' : 'none';
}

/** The subset of UpdaterState worth persisting between launches. */
export interface PersistedUpdaterState {
  lastCheckedAt: string | null;
  lastResult: UpdaterState['lastResult'];
  lastError: string | null;
  availableVersion: string | null;
  /** Survives relaunch: a shell restarted for some other reason is still behind. */
  staleSince: string | null;
}

export function emptyPersisted(): PersistedUpdaterState {
  return {
    lastCheckedAt: null,
    lastResult: null,
    lastError: null,
    availableVersion: null,
    staleSince: null,
  };
}

/**
 * Parse persisted state read off disk. Unknown/corrupt content yields "never
 * checked" rather than a thrown boot error — the app must still launch — but it
 * deliberately does NOT invent a check time, so the panel still says "never".
 */
export function parsePersisted(raw: string): PersistedUpdaterState {
  try {
    const v = JSON.parse(raw) as Partial<PersistedUpdaterState>;
    const results: UpdaterState['lastResult'][] = [
      'up-to-date',
      'update-available',
      'downloaded',
      'error',
    ];
    return {
      lastCheckedAt: typeof v.lastCheckedAt === 'string' ? v.lastCheckedAt : null,
      lastResult: results.includes(v.lastResult as UpdaterState['lastResult'])
        ? (v.lastResult as UpdaterState['lastResult'])
        : null,
      lastError: typeof v.lastError === 'string' ? v.lastError : null,
      availableVersion: typeof v.availableVersion === 'string' ? v.availableVersion : null,
      staleSince: typeof v.staleSince === 'string' ? v.staleSince : null,
    };
  } catch {
    return emptyPersisted();
  }
}

/** Said of an app installed from the .deb, which is never replaced by Patch itself. */
export const DEB_REASON =
  'installed from the .deb, which Patch does not update itself — download the new .deb to update';

/** The .deb of `version`, as the release and a server's downloads folder name it. */
export const debName = (version: string): string => `Patch-${version}-amd64.deb`;

/**
 * Reasons the updater cannot work, checked in the order a user would hit them.
 * Returns null when it should function.
 *
 * Each of these was a REAL breakage in the shipped app, silently short-circuiting
 * the update check. Naming them turns "updates never appear" into a specific,
 * fixable sentence in the panel.
 */
export function diagnoseUpdater(env: {
  /** app.isPackaged — a `pnpm dev` run has nothing to update. */
  isPackaged: boolean;
  /** Does `<resources>/app-update.yml` exist? Absent for a `--dir` build. */
  hasUpdateConfig: boolean;
  /** The running app's version. */
  version: string;
  /** Is the bundle signed with a real (non-adhoc) identity? */
  signed: boolean;
  /**
   * The platform the shell runs on. Only macOS gates an update on the bundle's
   * signature (Squirrel.Mac); on Linux electron-updater replaces the AppImage
   * file itself, which it can only do when the app was started from one.
   */
  platform: NodeJS.Platform;
  /** Linux: the path of the AppImage this app runs from (`$APPIMAGE`), if any. */
  appImage?: string | undefined;
  /** What electron-builder packed this app as (`resources/package-type`): `deb` for the .deb. */
  packageType?: string | undefined;
}): string | null {
  if (!env.isPackaged) {
    return 'running from source (pnpm dev) — only a packaged build can self-update';
  }
  if (!env.hasUpdateConfig) {
    return (
      'this build has no app-update.yml, so it can never check for updates — ' +
      'it was produced by `dist:dry` (--dir). Rebuild with `pnpm ship desktop`.'
    );
  }
  if (/^0\.0\.0/.test(env.version)) {
    return `version is ${env.version}, which can never compare as older than a release — rebuild with a real version`;
  }
  if (env.platform === 'linux') {
    if (!env.appImage && env.packageType === 'deb') return DEB_REASON;
    if (!env.appImage) {
      return (
        'this app was not started from its AppImage (no $APPIMAGE), so there is no file ' +
        'for the updater to replace — run the downloaded Patch AppImage to get updates'
      );
    }
    return null;
  }
  if (!env.signed) {
    // Measured, not assumed: an adhoc build downloads the update and then fails
    // validation ("code has no resources but signature indicates they must be
    // present"). A Developer ID is NOT required — Squirrel's designated requirement
    // is `identifier … and certificate root = H"…"` with no `anchor apple` clause, so
    // any trusted code-signing identity works, self-signed included (spec/11 §
    // Desktop code signing).
    return (
      'this build is adhoc-signed, so macOS will refuse to APPLY a downloaded ' +
      'update — Squirrel requires the update to carry the same code-signing ' +
      'certificate as the installed app, and adhoc has none. Checking and ' +
      'downloading work; installing needs a signed build (any trusted ' +
      'code-signing identity, not necessarily an Apple Developer ID).'
    );
  }
  return null;
}

/**
 * Fold an updater event into new state. Pure, so the whole state machine is
 * testable without Electron or a live feed.
 */
export type UpdaterEvent =
  | { type: 'check-started' }
  | { type: 'up-to-date'; at: string }
  | { type: 'available'; version: string; at: string; downloadUrl?: string }
  | { type: 'downloaded'; version: string; at: string }
  | { type: 'error'; kind: 'check' | 'install'; message: string; at: string }
  | { type: 'page-stale'; since: string | null }
  | { type: 'installing' };

function settle(state: UpdaterState): UpdaterState {
  const behind = state.pageStale || state.availableVersion !== null || state.downloaded;
  const next = { ...state, staleSince: behind ? state.staleSince : null };
  return { ...next, restart: restartOf(next) };
}

function step(state: UpdaterState, event: UpdaterEvent): UpdaterState {
  switch (event.type) {
    case 'check-started':
      // Keep the previous result visible while re-checking: blanking it would
      // make a failed check look like "no answer yet" forever.
      return { ...state, checking: true };
    case 'up-to-date':
      return {
        ...state,
        checking: false,
        lastCheckedAt: event.at,
        lastResult: 'up-to-date',
        lastError: null,
        lastErrorKind: null,
        availableVersion: null,
        downloadUrl: null,
        downloaded: false,
      };
    case 'available': {
      // What is staged on disk may be an older build; only this version counts.
      const staged = state.downloaded && state.availableVersion === event.version;
      return {
        ...state,
        checking: false,
        lastCheckedAt: event.at,
        lastResult: staged ? 'downloaded' : 'update-available',
        lastError: null,
        lastErrorKind: null,
        availableVersion: event.version,
        downloadUrl: event.downloadUrl ?? null,
        downloaded: staged,
        // First sighting starts the clock; later sightings do NOT restart it.
        staleSince: state.staleSince ?? event.at,
      };
    }
    case 'downloaded':
      return {
        ...state,
        checking: false,
        lastCheckedAt: event.at,
        lastResult: 'downloaded',
        lastError: null,
        lastErrorKind: null,
        availableVersion: event.version,
        downloaded: true,
        staleSince: state.staleSince ?? event.at,
      };
    case 'error':
      // An error clears neither the previous availableVersion nor `downloaded`
      // (an update that is already staged is still installable), but it does
      // record that this check failed, and never reports it as up to date.
      return {
        ...state,
        checking: false,
        lastCheckedAt: event.at,
        lastResult: 'error',
        lastError: event.message,
        lastErrorKind: event.kind,
        installing: false,
      };
    case 'page-stale':
      return {
        ...state,
        pageStale: event.since !== null,
        staleSince: state.staleSince ?? event.since,
      };
    case 'installing':
      return { ...state, installing: true };
  }
}

export function reduceUpdater(state: UpdaterState, event: UpdaterEvent): UpdaterState {
  return settle(step(state, event));
}

export function persistedOf(state: UpdaterState): PersistedUpdaterState {
  return {
    lastCheckedAt: state.lastCheckedAt,
    lastResult: state.lastResult,
    lastError: state.lastError,
    availableVersion: state.availableVersion,
    staleSince: state.staleSince,
  };
}

/**
 * True when version `a` is the same as or older than `b`. Numeric core first;
 * on a tie a prerelease (`1.0.0-rc.1`) is older than its release (`1.0.0`), per
 * semver, and prerelease identifiers compare numerically when both are numbers.
 */
export function versionAtMost(a: string, b: string): boolean {
  const [coreA = '', preA] = a.split(/-(.*)/s);
  const [coreB = '', preB] = b.split(/-(.*)/s);
  const pa = coreA.split('.').map((n) => Number.parseInt(n, 10));
  const pb = coreB.split('.').map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return a === b;
    if (x !== y) return x < y;
  }
  if (preA === undefined) return preB === undefined;
  if (preB === undefined) return true;
  const ia = preA.split('.');
  const ib = preB.split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    const x = ia[i];
    const y = ib[i];
    if (x === undefined) return true;
    if (y === undefined) return false;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y);
    if (nx !== ny) return nx;
    return x < y;
  }
  return true;
}

/** Build the initial state from the running app plus whatever was persisted. */
export function initialUpdaterState(args: {
  currentVersion: string;
  gitSha: string | null;
  builtAt: string | null;
  feedUrl: string | null;
  disabledReason: string | null;
  persisted: PersistedUpdaterState;
}): UpdaterState {
  // The persisted "waiting" version may be the one we are now running: the
  // install worked and the binary was replaced, but the file still names it.
  const installed =
    args.persisted.availableVersion !== null &&
    versionAtMost(args.persisted.availableVersion, args.currentVersion);
  const persisted: PersistedUpdaterState = installed
    ? { ...args.persisted, availableVersion: null, staleSince: null, lastResult: null }
    : args.persisted;
  // `downloaded` is false below, so the result the panel reads must agree: a
  // persisted 'downloaded' would say "ready — restart to apply" with the banner
  // hidden and Restart refused. Until electron-updater re-confirms the staged
  // file, the honest reading is that an update is available.
  const lastResult =
    persisted.lastResult === 'downloaded' ? 'update-available' : persisted.lastResult;
  return settle({
    currentVersion: args.currentVersion,
    gitSha: args.gitSha,
    builtAt: args.builtAt,
    feedUrl: args.feedUrl,
    disabledReason: args.disabledReason,
    lastCheckedAt: persisted.lastCheckedAt,
    lastResult,
    lastError: persisted.lastError,
    lastErrorKind: persisted.lastResult === 'error' ? 'check' : null,
    availableVersion: persisted.availableVersion,
    downloadUrl: null,
    downloaded: false, // a downloaded update does not survive a relaunch decision.
    checking: false,
    // A relaunch is not an install: the shell that comes back is the same
    // build, so if it was behind before it is behind now. Only `quitAndInstall`
    // clears this, and it clears it by replacing the binary.
    staleSince: persisted.staleSince,
    pageStale: false,
    installing: false,
    restart: 'none',
  });
}

/**
 * An updater error as one short clause for the banner, which prefixes it with
 * "Couldn't install Patch <version>:". Squirrel's messages carry the full
 * file:// path of the staged bundle, which says nothing to the person reading.
 */
export function conciseReason(message: string): string {
  // ShipIt found no bundle with the running app's id in the update: the app id
  // changed (docs/desktop-packaging.md § Changing the app id). It cannot be
  // fixed by retrying, so say what to do instead of quoting Squirrel.
  if (/Could not locate update bundle for/i.test(message)) {
    return 'this Patch is an older app id and cannot update itself; install the latest Patch from the download page once';
  }
  return (message.split('\n')[0] ?? '')
    .replace(/\s*at URL\s+\S+/gi, '')
    .replace(/\s*\S+:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.$/, '');
}

/**
 * How loudly the pending-update banner should speak, by how long this shell has
 * been behind.
 *
 * Modelled on Chrome, which is the only updater most people tolerate: it never
 * relaunches itself, it just puts a button in the corner and lets it change
 * colour — green, then amber, then red — until you press it. Slack's contribution
 * is the wording: say which version is waiting and what pressing it does.
 *
 * The thresholds are shorter than Chrome's 2/4/7 days because restarting Patch
 * costs seconds and it ships many times a day, but the shape is the same: the
 * first hours are quiet, and it only becomes insistent once being behind is a
 * real fact about the install rather than a deploy that landed a minute ago.
 *
 * This is deliberately NOT a countdown to a forced restart. There is no forced
 * restart; the escalation is the whole mechanism.
 */
export type UpdateUrgency = 'none' | 'ready' | 'due' | 'overdue';

/** Behind for less than this, the banner is quiet and informational. */
export const URGENCY_DUE_MS = 8 * 60 * 60 * 1000;
/** Behind for longer than this, the banner is at its loudest. */
export const URGENCY_OVERDUE_MS = 3 * 24 * 60 * 60 * 1000;

export function updateUrgency(staleSince: string | null, now: number): UpdateUrgency {
  if (staleSince === null) return 'none';
  const since = Date.parse(staleSince);
  // An unparseable timestamp must not silently mean "not stale" — we know the
  // shell is behind, we just can't age it, so show it at its quietest rather
  // than hiding it.
  if (Number.isNaN(since)) return 'ready';
  const age = now - since;
  if (age >= URGENCY_OVERDUE_MS) return 'overdue';
  if (age >= URGENCY_DUE_MS) return 'due';
  return 'ready';
}

/** How long one update check may run before it is recorded as a failure. */
export const UPDATE_CHECK_TIMEOUT_MS = 2 * 60_000;

/**
 * One update check, bounded and single-flight. Dependencies are injected for
 * the same reason as `quitAndInstallNow`: main.ts imports electron.
 *
 * Without the bound, a feed that accepted the request and never answered left
 * `checking: true` for good and "Check now" awaiting forever; without
 * single-flight, each hourly re-check stacked another call on top of the stuck
 * one. Both ends are recorded as an `error` — never a quiet "up to date".
 */
export function createCheckRunner(deps: {
  start: () => void;
  record: (event: UpdaterEvent) => void;
  check: () => Promise<unknown>;
  /** True when the check emitted an outcome (events arrive via electron-updater). */
  hasOutcomeSinceStart: () => boolean;
  /** Reason to give when the check resolved but nothing answered. */
  silentReason?: () => string | null;
  timeoutMs?: number;
}): () => Promise<void> {
  const timeoutMs = deps.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS;
  let inFlight: Promise<void> | null = null;
  const fail = (message: string): void =>
    deps.record({ type: 'error', kind: 'check', message, at: new Date().toISOString() });

  const run = async (): Promise<void> => {
    deps.start();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    try {
      const outcome = await Promise.race([deps.check().then(() => 'done' as const), timedOut]);
      if (outcome === 'timeout') {
        fail(
          `update check timed out after ${Math.round(timeoutMs / 1000)}s — the feed did not answer`,
        );
        return;
      }
    } catch (err) {
      fail((err as Error).message);
      return;
    } finally {
      clearTimeout(timer);
    }
    if (!deps.hasOutcomeSinceStart()) {
      fail(
        deps.silentReason?.() ??
          'the updater returned no result (no update feed answered this check)',
      );
    }
  };

  return () => {
    inFlight ??= run().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

/**
 * Write the persisted state so a crash mid-write can never leave a truncated
 * file where the last good one was: stage to a sibling temp file, then rename
 * over the target. Dependencies are injected so the failure path is testable.
 */
export function savePersisted(
  file: string,
  state: PersistedUpdaterState,
  fs: {
    writeFile: (path: string, data: string) => void;
    rename: (from: string, to: string) => void;
  },
): void {
  const tmp = `${file}.tmp`;
  fs.writeFile(tmp, JSON.stringify(state, null, 2));
  fs.rename(tmp, file);
}

export type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

/**
 * Where the app's own updates come from, put in place of the placeholder (`updates.invalid`) the
 * shipped app-update.yml names. `url` ends in a slash; release files sit directly under it.
 */
export interface Feed {
  url: string;
  /** Take only a release the stable key signed too. */
  stableOnly: boolean;
}

/** The feed a Patch server publishes. */
export const serverFeed = (origin: string): Feed => ({
  url: `${origin}/api/desktop/`,
  stableOnly: false,
});

/**
 * An app follows the server it is connected to. One that runs its own server carries that server's
 * release, and one that could not start may have reached none: both take the project's stable release.
 */
export function feedFor(server: { origin: string; own: boolean } | null, repo: string): Feed {
  return server && !server.own
    ? serverFeed(server.origin)
    : { url: `https://github.com/${repo}/releases/latest/download/`, stableOnly: true };
}

/**
 * One file of the release `feed` publishes, beside the app's update feed.
 * Asked without a credential, like the feed: what makes the answer trustworthy is the
 * signature on release.json, not who was asked.
 */
export async function fetchReleaseFile(
  feed: Feed,
  name: string,
  fetchImpl: Fetch,
): Promise<Uint8Array> {
  const res = await fetchImpl(`${feed.url}${name}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(
      `the update feed answered ${res.status} for ${name}, so its release cannot be verified: not updating from it`,
    );
  }
  return new Uint8Array(await res.arrayBuffer());
}

/** The feed's release.json, once its signature has verified. */
export async function fetchRelease(
  feed: Feed,
  verifier: ReleaseVerifier,
  fetchImpl: Fetch,
): Promise<ReleaseManifest> {
  const manifest = await fetchReleaseFile(feed, 'release.json', fetchImpl);
  const signature = Buffer.from(
    await fetchReleaseFile(feed, 'release.json.sig', fetchImpl),
  ).toString('utf8');
  const release = verifier.verifyRelease(manifest, signature);
  if (feed.stableOnly && !verifier.isStableRelease(release, manifest, signature)) {
    throw new Error(`release ${release.version} is not signed as stable: not updating from it`);
  }
  return release;
}

/** The release file that says which app the release carries: its version and file name. */
export const APP_DESCRIPTION =
  process.platform === 'darwin' ? 'desktop-latest.json' : 'desktop-linux-latest.json';

/**
 * Downloads the app's update and returns its path once the signed release vouches for it: the
 * app it carries, which is often older than the release, is newer than the running one, and the
 * file is that app. Nothing is downloaded for a release that is refused, and a file that is
 * refused is deleted.
 */
export async function downloadVerifiedUpdate(deps: {
  release: () => Promise<ReleaseManifest>;
  /** The release's APP_DESCRIPTION, as the server gives it. */
  description: () => Promise<Uint8Array>;
  verifier: ReleaseVerifier;
  /** The running app's version. */
  running: string;
  /** Resolves to the downloaded file, which carries its release file name. */
  download: () => Promise<string>;
}): Promise<string> {
  const release = await deps.release();
  const description = await deps.description();
  deps.verifier.checkReleaseFile(
    release,
    APP_DESCRIPTION,
    createHash('sha256').update(description).digest('hex'),
  );
  const app = JSON.parse(Buffer.from(description).toString('utf8')) as {
    version: string;
    file: string;
  };
  deps.verifier.checkReleaseIsNewer(app, deps.running);
  const file = await deps.download();
  try {
    if (basename(file) !== app.file)
      throw new Error(`the server offers ${basename(file)}, but the release's app is ${app.file}`);
    const hash = createHash('sha256');
    await pipeline(createReadStream(file), hash);
    deps.verifier.checkReleaseFile(release, app.file, hash.digest('hex'));
  } catch (err) {
    await rm(file, { force: true });
    throw err;
  }
  return file;
}
