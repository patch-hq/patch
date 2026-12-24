// The update watchdog that already-installed host builds start in front of an installer, as
// those builds have it. A host of such a build spawns it (a separate process of its own build)
// and then runs this build's installer, so a test runs the real behaviour against what the new
// installer and host write. Delete this file, and its test, once the lowest host version the
// server supports is a build that does not start a watchdog.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruneVersions } from '../../src/update/prune.js';
import { afterFailure } from '../../src/update/policy.js';
import { readRecord, updateRecord, type ReportProblem } from '../../src/update/record.js';

interface Health {
  attempt: string;
  starts: number[];
  ready?: { pid: number; at: number };
}

function readHealth(home: string, attempt: string, report: ReportProblem): Health {
  const path = join(home, 'update-probation.health.json');
  const none: Health = { attempt, starts: [] };
  if (!existsSync(path)) return none;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Health;
    if (!Array.isArray(parsed.starts)) throw new Error('no starts list');
    return parsed.attempt === attempt ? parsed : none;
  } catch (err) {
    report(`${path} is unreadable (${(err as Error).message}); reading it as empty`);
    return none;
  }
}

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
