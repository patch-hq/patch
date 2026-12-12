// Update probation: a freshly installed host is only kept once it has proved itself
// (spec/02 § Updating).
//
// Before an update's installer runs, the host that started it also starts a watchdog: a
// SEPARATE process running the OLD, known-good build, since a host that crash-loops at start
// (the 1.1.1593 Mac outage) can never roll itself back. It judges the new host by the facts
// that host writes down (probation.ts) and by whether those processes are alive, never by
// the server: a slow boot is not a failure, and neither is a server that is down.

import { spawn } from 'node:child_process';
import { pruneVersions } from '../installer/post/prune.js';
import { markAttemptedForOlderBuilds } from './legacyProbation.js';
import { afterFailure } from './policy.js';
import { readHealth } from './probation.js';
import { readRecord, updateRecord, type ReportProblem } from './record.js';

/** CLI flag that makes host.mjs run the watchdog instead of the host. */
export const WATCHDOG_FLAG = '--update-watchdog';

/** A ready process must have stayed alive this long to count as healthy. */
export const PROBATION_READY_MS = 60_000;
/** This many start attempts that died without ever becoming ready is a crash loop. */
const CRASH_LOOP_STARTS = 3;
/** With no live process to wait for, the update is given this long before it is taken back. */
export const PROBATION_BACKSTOP_MS = 30 * 60_000;
const POLL_MS = 5_000;

/** Whether `pid` is a running process (EPERM means it is, and is someone else's). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export type ProbationVerdict = 'committed' | 'rolled-back' | 'no-attempt' | 'superseded';

export interface WatchdogDeps {
  home: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  isAlive?: (pid: number) => boolean;
  /** Put `from` back as the running version. Rejects when it cannot. */
  rollBack: (from: string) => Promise<void>;
  log: (line: string) => void;
}

/** Judge the update on probation: commit it, or roll back to the previous version. */
export async function runWatchdog(deps: WatchdogDeps): Promise<ProbationVerdict> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const isAlive = deps.isAlive ?? pidAlive;
  const report: ReportProblem = deps.log;
  const attempt = readRecord(deps.home, report).attempt;
  if (!attempt) return 'no-attempt';
  deps.log(`watching ${attempt.from} → ${attempt.to}`);

  let reason: string;
  for (;;) {
    const current = readRecord(deps.home, report).attempt;
    // The installer failed and the host recorded it, or a newer update started: not ours to judge.
    if (!current) return 'no-attempt';
    if (current.id !== attempt.id) return 'superseded';
    const { starts, ready } = readHealth(deps.home, attempt.id, report);
    const t = now();
    if (ready && isAlive(ready.pid) && t - ready.at >= PROBATION_READY_MS) {
      await updateRecord(deps.home, report, (rec) => {
        const { attempt: _a, since: _s, nextRetryAt: _n, ...rest } = rec;
        return {
          ...rest,
          attempts: 0,
          ...(rec.wanted === attempt.to ? { wanted: undefined } : {}),
          outcome: {
            attemptId: attempt.id,
            version: attempt.to,
            at: t,
            result: 'succeeded',
            message: `updated ${attempt.from} → ${attempt.to}`,
          },
        };
      });
      deps.log(
        `${attempt.to} has been running since ${new Date(ready.at).toISOString()} — committed`,
      );
      // Last, and nothing is loaded after it: this process runs from the folder it may remove.
      pruneVersions(deps.home, report);
      return 'committed';
    }
    const live = new Set(starts.filter(isAlive));
    const dead = new Set(starts).size - live.size;
    if (!ready && dead >= CRASH_LOOP_STARTS) {
      reason = `${attempt.to} died ${dead} times at start without ever becoming ready`;
      break;
    }
    if (live.size === 0 && t - attempt.startedAt >= PROBATION_BACKSTOP_MS) {
      reason = `${attempt.to} had no running process ${Math.round(PROBATION_BACKSTOP_MS / 60_000)} min after the update started (${starts.length} start(s) recorded)`;
      break;
    }
    await sleep(POLL_MS);
  }

  deps.log(`${reason} — rolling back to ${attempt.from}`);
  try {
    await deps.rollBack(attempt.from);
    markAttemptedForOlderBuilds(deps.home, attempt.to);
  } catch (err) {
    reason += `; ROLLBACK FAILED: ${(err as Error).message}`;
  }
  await updateRecord(deps.home, report, (rec) =>
    afterFailure(
      rec,
      attempt.id,
      attempt.to,
      { code: 'probation', message: reason, result: 'rolled-back' },
      now(),
    ),
  );
  deps.log(reason);
  return 'rolled-back';
}

/** Start the watchdog from the running (old, good) build, in its own session so the installer's service restart does not take it down with the host. */
export function spawnWatchdog(opts: {
  nodePath: string;
  programPath: string;
  logFd: number;
}): void {
  const child = spawn(opts.nodePath, [opts.programPath, WATCHDOG_FLAG], {
    detached: true,
    stdio: ['ignore', opts.logFd, opts.logFd],
  });
  child.unref();
}
