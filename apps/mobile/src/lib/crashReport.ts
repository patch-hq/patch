// Crash capture: what the phone does when something throws.
//
// A crash on the phone otherwise leaves no text anywhere the developer can
// read. Every caught crash — the chat-screen error boundary, the global JS
// handler, and a native crash found on the next launch — goes through
// `recordCrash`, which
//   1. persists the report to MMKV synchronously (a fatal error may kill the
//      process before any network call finishes), then
//   2. POSTs it to the server (`/api/client-crashes`, stored in the server's
//      data dir and logged at error level), removing it from MMKV on success.
// `flushPendingCrashes` re-sends whatever a previous run could not deliver.
//
// Reports are only sent when the user has turned on "Share crash reports"
// (exitLog.ts, off by default). Otherwise a crash is written to the on-device
// exit log alone and nothing is queued or sent.
//
// NO FALLBACK: a report that cannot be delivered stays queued and is surfaced
// through the error toasts; it is never dropped quietly. The one exception is a
// 4xx: the server rejected the report itself, so resending can never succeed —
// it is surfaced once and removed from the queue.

import { emitAppEvent } from './appEvents';
import { NativeModules, Platform } from 'react-native';
import { CLIENT_CRASH_LIMITS } from '@patch/wire';
import { api, ApiError, type CrashReport } from '../api/rest';
import { store } from './credential';
import { mobileBuildInfo } from './buildInfo';
import { startStallWatchdog } from './stallWatchdog';
import { beginSession, logExit, noteCrashed, telemetryEnabled, trackSession } from './exitLog';

const PENDING_KEY = 'patch.crash.pending';
/** Oldest reports are dropped past this, so a crash loop cannot fill storage. */
const MAX_PENDING = 20;

let context: { chatId?: string } = {};

/** The chat currently on screen, attached to any crash while it is open. */
export function setCrashContext(next: { chatId?: string }): void {
  context = next;
}

function readPending(): CrashReport[] {
  const raw = store().getString(PENDING_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as CrashReport[];
  } catch (err) {
    // Our own queue is corrupt: say so, and start a clean one.
    console.error('crash queue:', String(err));
    return [];
  }
}

function writePending(list: CrashReport[]): void {
  store().set(PENDING_KEY, JSON.stringify(list.slice(-MAX_PENDING)));
}

export function describeError(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) {
    return { message: err.message, ...(err.stack ? { stack: err.stack } : {}) };
  }
  return { message: String(err) };
}

/** Cut every field to the server's cap, keeping the head (the throw site). */
function fitToServerLimits(report: CrashReport): CrashReport {
  const out: CrashReport = { ...report };
  for (const key of Object.keys(CLIENT_CRASH_LIMITS) as (keyof typeof CLIENT_CRASH_LIMITS)[]) {
    const value = out[key];
    if (typeof value === 'string' && value.length > CLIENT_CRASH_LIMITS[key]) {
      out[key] = value.slice(0, CLIENT_CRASH_LIMITS[key]);
    }
  }
  return out;
}

async function send(report: CrashReport): Promise<void> {
  try {
    await api.reportCrash(fitToServerLimits(report));
  } catch (err) {
    console.error('crash report:', String(err));
    // A 4xx will never succeed on retry; keep it queued only for 5xx/network.
    if (!(err instanceof ApiError && err.status >= 400 && err.status < 500)) return;
  }
  writePending(
    readPending().filter((r) => r.occurredAt !== report.occurredAt || r.message !== report.message),
  );
}

/** Persist a crash and send it to the server. Resolves once delivery was attempted. */
export function recordCrash(
  partial: Omit<CrashReport, 'occurredAt' | 'build'> & { occurredAt?: number },
): Promise<void> {
  const info = mobileBuildInfo();
  const report: CrashReport = {
    ...(context.chatId && !partial.chatId ? { chatId: context.chatId } : {}),
    ...partial,
    occurredAt: partial.occurredAt ?? Date.now(),
    build: `${info.version}${info.gitSha ? `+${info.gitSha}` : ''}`,
  };
  // A native crash is the previous run's: it must not mark this session as crashed.
  if (report.source !== 'native') noteCrashed();
  emitAppEvent({ type: 'crash' });
  logExit('crash', `${report.source}: ${report.message}`.slice(0, 300), report.occurredAt);
  if (!telemetryEnabled()) return Promise.resolve();
  writePending([...readPending(), report]);
  return send(report);
}

/** Re-send every report an earlier run persisted but could not deliver. */
export async function flushPendingCrashes(): Promise<void> {
  if (!telemetryEnabled()) {
    // Sharing is off: reports queued while it was on are not sent.
    writePending([]);
    return;
  }
  for (const report of readPending()) await send(report);
}

interface ErrorUtilsLike {
  getGlobalHandler: () => (error: unknown, isFatal?: boolean) => void;
  setGlobalHandler: (h: (error: unknown, isFatal?: boolean) => void) => void;
}

/** Record every uncaught JS error, then hand it to the previous handler. */
export function installGlobalCrashHandler(): void {
  const utils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (!utils) throw new Error('ErrorUtils missing — cannot install the crash handler');
  const previous = utils.getGlobalHandler();
  utils.setGlobalHandler((error, isFatal) => {
    void recordCrash({ source: 'global', ...describeError(error), fatal: isFatal === true });
    previous(error, isFatal);
  });
}

interface NativeCrash {
  message: string;
  stack: string;
  occurredAt: number;
}

/** A previous run Android says was ended on purpose (force stop, install): not a crash. */
interface NativeStop {
  stoppedBy: string;
  occurredAt: number;
}

interface PatchCrashModule {
  takeLastExit: () => Promise<NativeCrash | NativeStop | null>;
}

/**
 * Native (Kotlin/Java or process-level) crash of the previous run, if any. The
 * PatchCrash module wrote it to disk as the process died; reading it hands it
 * over and clears it. Android only — there is nothing native to read elsewhere.
 */
async function takeNativeExit(): Promise<NativeCrash | NativeStop | null> {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as Record<string, unknown>)['PatchCrash'] as
    | PatchCrashModule
    | undefined;
  if (!mod) {
    throw new Error(
      'PatchCrash native module missing — is PatchCrashPackage registered and the prebuild current?',
    );
  }
  return mod.takeLastExit();
}

/**
 * Android 12+ hands back a native crash's trace as a binary protobuf tombstone,
 * which read as text is control characters and U+FFFD. Plain text passes
 * through; a binary one is reduced to its printable runs (signal, thread names,
 * function and library names) so the report stays readable.
 */
export function readableTrace(trace: string): string {
  // eslint-disable-next-line no-control-regex
  const binary = /[\u0000-\u0008\u000e-\u001f\ufffd]/.test(trace);
  if (!binary) return trace;
  const runs = trace.match(/[\x20-\x7e]{4,}/g) ?? [];
  return `[binary tombstone, printable strings only]\n${runs.join('\n')}`;
}

async function reportNativeCrash(crash: NativeCrash): Promise<void> {
  await recordCrash({
    source: 'native',
    message: crash.message,
    stack: readableTrace(crash.stack),
    occurredAt: crash.occurredAt,
    fatal: true,
  });
}

/** Report the previous run's native crash, if any. Resolves true when there was one. */
export async function collectNativeCrash(): Promise<boolean> {
  const exit = await takeNativeExit();
  if (!exit || 'stoppedBy' in exit) return false;
  const crash = exit;
  await reportNativeCrash(crash);
  return true;
}

let captureStarted = false;

/**
 * Everything the app does at startup for crash capture. Once per process: the
 * root layout's effect can run again in the same process (a remount), and a
 * second `beginSession` would read the live first session as a previous run that
 * stopped, filing a false "unexpected exit" a moment after launch.
 */
export function startCrashCapture(): void {
  if (captureStarted) return;
  captureStarted = true;
  installGlobalCrashHandler();
  void flushPendingCrashes();
  void (async () => {
    // The native crash must be read BEFORE the session check: otherwise a run
    // that died natively is also filed as "stopped while open, no crash recorded".
    let exit: NativeCrash | NativeStop | null = null;
    try {
      exit = await takeNativeExit();
    } catch (err) {
      console.error('native crash check:', String(err));
    }
    const crash = exit && 'message' in exit ? exit : null;
    const stoppedBy = exit && 'stoppedBy' in exit ? exit.stoppedBy : null;
    const launch = beginSession(Date.now(), crash !== null, undefined, stoppedBy);
    trackSession();
    startStallWatchdog(reportStall);
    if (crash) await reportNativeCrash(crash);
    if (launch.unexplained && launch.entry) await recordExit(launch.entry.detail, launch.entry.at);
  })();
}

/** Let `startCrashCapture` run again. For tests only. */
export function resetCrashCaptureForTests(): void {
  captureStarted = false;
}

/** Queue and send a report that is not a caught crash, when sharing is on. */
async function share(source: CrashReport['source'], message: string, fatal: boolean, at: number) {
  if (!telemetryEnabled()) return;
  const info = mobileBuildInfo();
  const report: CrashReport = {
    source,
    message,
    fatal,
    occurredAt: at,
    build: `${info.version}${info.gitSha ? `+${info.gitSha}` : ''}`,
  };
  writePending([...readPending(), report]);
  await send(report);
}

/** An exit we only found on relaunch: shared like a crash when sharing is on. */
function recordExit(detail: string, at: number): Promise<void> {
  return share('native', `unexpected exit: ${detail}`, true, at);
}

/** A long JS stall that recovered: the host log names the screen it was on. */
function reportStall(detail: string, at: number): void {
  void share('stall', detail, false, at);
}
