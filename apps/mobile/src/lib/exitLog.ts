// On-device exit log: why did the app stop?
//
// Everything here stays on the phone, in MMKV, and is shown in Settings ->
// Updates -> "Exits" so the user can read it, copy it and clear it. Nothing
// leaves the device unless the user turns on "Share crash reports"
// (`telemetryEnabled`, off by default); only then do crashes and unexplained
// exits go to the paired server (crashReport.ts).
//
// Android gives a JS app no "I am being killed" callback, so an exit is found
// on the NEXT launch from a session marker written while running: the app's
// foreground/background state, a heartbeat, the build and OTA update id. A
// marker still saying "foreground" with no crash and no restart the user asked
// for means the app stopped while in use for a reason we did not see (system
// kill, native abort). A changed build or update id says an update was applied.

import { AppState } from 'react-native';
import * as Updates from 'expo-updates';
import { store } from './credential';
import { mobileBuildInfo } from './buildInfo';

const LOG_KEY = 'patch.exitLog.v1';
const SESSION_KEY = 'patch.exitSession.v1';
const SHARE_KEY = 'patch.shareCrashReports.v1';
const MAX_ENTRIES = 100;
const HEARTBEAT_MS = 30_000;

type ExitKind =
  | 'crash'
  | 'unexpected-exit'
  | 'stopped'
  | 'restart'
  | 'updated'
  | 'closed'
  | 'stall';

interface ExitEntry {
  at: number;
  kind: ExitKind;
  /** One plain sentence, free of chat content. */
  detail: string;
}

interface Session {
  startedAt: number;
  lastSeenAt: number;
  state: 'active' | 'background';
  build: string;
  updateId: string | null;
  /** When this build and update first launched on this phone: when it last updated. */
  runningSince: number;
  /** Set when the session ended for a reason we already know. */
  endedBy?: 'crash' | 'restart' | 'install';
  /** What the app was showing and doing, kept current by the stall watchdog. */
  context?: string;
}

/** Off by default: nothing is sent anywhere until the user turns this on. */
export function telemetryEnabled(): boolean {
  return store().getBoolean(SHARE_KEY) === true;
}

export function setTelemetryEnabled(on: boolean): void {
  store().set(SHARE_KEY, on);
}

export function readExitLog(): ExitEntry[] {
  const raw = store().getString(LOG_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as ExitEntry[];
  } catch (err) {
    // Our own log is corrupt: say so in the log itself and start again.
    const fresh: ExitEntry[] = [
      {
        at: Date.now(),
        kind: 'closed',
        detail: `exit log was unreadable and was reset: ${String(err)}`,
      },
    ];
    store().set(LOG_KEY, JSON.stringify(fresh));
    return fresh;
  }
}

export function clearExitLog(): void {
  store().remove(LOG_KEY);
}

export function logExit(kind: ExitKind, detail: string, at = Date.now()): ExitEntry {
  const entry: ExitEntry = { at, kind, detail };
  store().set(LOG_KEY, JSON.stringify([...readExitLog(), entry].slice(-MAX_ENTRIES)));
  return entry;
}

/** The log as text, for the user to copy or share by hand. */
export function exitLogText(entries: ExitEntry[] = readExitLog()): string {
  return entries.map((e) => `${new Date(e.at).toISOString()}  ${e.kind}  ${e.detail}`).join('\n');
}

function readSession(): Session | null {
  const raw = store().getString(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Session;
  } catch (err) {
    logExit('closed', `session marker was unreadable and was reset: ${String(err)}`);
    return null;
  }
}

function writeSession(patch: Partial<Session>): void {
  const current = readSession();
  if (!current) throw new Error('exit log: no session started');
  store().set(SESSION_KEY, JSON.stringify({ ...current, ...patch }));
}

function currentBuild(): string {
  const info = mobileBuildInfo();
  return `${info.version}${info.gitSha ? `+${info.gitSha}` : ''}`;
}

/** Remember what the app is doing, so an exit we only find later can say. */
export function noteContext(context: string): void {
  if (readSession()) writeSession({ context });
}

/** The user pressed a restart (Updates.reloadAsync): that ending is expected. */
export function noteIntentionalRestart(
  detail = 'restarted from Settings to apply an update',
): void {
  logExit('restart', detail);
  writeSession({ endedBy: 'restart' });
}

/**
 * Android's installer is about to replace this app with a new APK. A finished
 * install kills the process with no callback, so mark the ending as expected
 * first; `noteInstallAborted` takes the mark back if the app is still running.
 */
export function noteInstallStarting(): void {
  if (readSession()) writeSession({ endedBy: 'install' });
}

/** The installer closed and this app is still running: nothing was installed. */
export function noteInstallAborted(): void {
  const session = readSession();
  if (session?.endedBy === 'install') writeSession({ endedBy: undefined });
}

/** A crash was caught this session; the next launch should not call it unexplained. */
export function noteCrashed(): void {
  if (readSession()) writeSession({ endedBy: 'crash' });
}

interface LaunchFinding {
  entry: ExitEntry | null;
  /** True when the previous run stopped in use for a reason we did not see. */
  unexplained: boolean;
}

/**
 * Compare the previous run's marker with this launch, log what it shows, and
 * start the marker for this run. Call once, first thing at startup.
 * `previousCrashedNatively`: a native crash of the previous run was found, so
 * its stopping is explained.
 */
export function beginSession(
  now = Date.now(),
  previousCrashedNatively = false,
  appState: string | null | undefined = AppState.currentState,
  /** Why Android says the previous process ended, when it was deliberate (a force stop, an install). */
  stoppedBy: string | null = null,
): LaunchFinding {
  const previous = readSession();
  const build = currentBuild();
  const updateId = Updates.updateId ?? null;
  let finding: LaunchFinding = { entry: null, unexplained: false };

  if (previous) {
    const changed = previous.build !== build || previous.updateId !== updateId;
    if (changed) {
      finding = {
        entry: logExit('updated', `now running ${build}; previous run was ${previous.build}`, now),
        unexplained: false,
      };
    }
    // An applied update (APK install or OTA reload) ends the old process by design,
    // so a changed build is an explained exit, not an unexpected one.
    if (!previous.endedBy && !previousCrashedNatively && !changed && previous.state === 'active') {
      const since = Math.round((now - previous.lastSeenAt) / 1000);
      // Android recorded a deliberate stop: logged here, but not a crash to report.
      finding =
        stoppedBy !== null
          ? {
              entry: logExit(
                'stopped',
                `stopped while open by ${stoppedBy}; last seen ${since}s before relaunch`,
                now,
              ),
              unexplained: false,
            }
          : {
              entry: logExit(
                'unexpected-exit',
                `stopped while open, no crash recorded; last seen ${since}s before relaunch${previous.context ? `; last context: ${previous.context}` : ''}`,
                now,
              ),
              unexplained: true,
            };
    }
  }

  store().set(
    SESSION_KEY,
    JSON.stringify({
      startedAt: now,
      lastSeenAt: now,
      // A process Android starts in the background (a push, a service) is not
      // "in use": the OS reclaiming it is normal, not an unexplained exit.
      state: appState === 'active' ? 'active' : 'background',
      build,
      updateId,
      runningSince:
        previous && previous.build === build && previous.updateId === updateId
          ? previous.runningSince
          : now,
    } satisfies Session),
  );
  return finding;
}

/** When the running build first launched on this phone, or null before `beginSession`. */
export function runningSince(): number | null {
  return readSession()?.runningSince ?? null;
}

/** Keep the marker current while the app runs. Returns a teardown. */
export function trackSession(): () => void {
  const sub = AppState.addEventListener('change', (next) => {
    writeSession({
      state: next === 'active' ? 'active' : 'background',
      lastSeenAt: Date.now(),
    });
  });
  const timer = setInterval(() => {
    if (AppState.currentState === 'active') writeSession({ lastSeenAt: Date.now() });
  }, HEARTBEAT_MS);
  return () => {
    sub.remove();
    clearInterval(timer);
  };
}
