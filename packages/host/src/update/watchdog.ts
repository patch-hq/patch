// Update probation: a freshly installed host is only kept once it has proved itself
// (spec/02 § Updating).
//
// Before an update's installer runs, the host that started it also starts a watchdog: a
// SEPARATE process running the OLD, known-good build, since a host that crash-loops at start
// (the 1.1.1593 Mac outage) can never roll itself back. The new host, once connected to the
// server, keeps a heartbeat fresh. The watchdog commits the update when that host has stayed
// connected for `stableMs`; if it has not by `deadlineMs` it puts `current` back to the old
// version and restarts onto it.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from '../atomicWrite.js';
import { afterFailure } from './policy.js';
import { readRecord, updateRecord, type ReportProblem } from './record.js';

/** CLI flag that makes host.mjs run the watchdog instead of the host. */
export const WATCHDOG_FLAG = '--update-watchdog';

export const PROBATION_STABLE_MS = 60_000;
export const PROBATION_DEADLINE_MS = 5 * 60_000;
const POLL_MS = 5_000;
/** The heartbeat is written every 10s; older than this means the host is gone. */
const ALIVE_FRESH_MS = 30_000;

interface Alive {
  version: string;
  pid: number;
  since: number;
  at: number;
}

const alivePath = (home: string): string => join(home, 'update-probation.alive.json');

function readJson<T>(path: string): T | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : undefined;
}

/**
 * Whether `version` is on probation: an attempt to it is in the record, or an older host that
 * started the update left its own probation file. Those older builds' watchdogs read the same
 * heartbeat, so it is written for them too. Delete the legacy half with the builds that
 * wrote `update-probation.json`.
 */
export function onProbation(home: string, version: string, report: ReportProblem): boolean {
  if (readRecord(home, report).attempt?.to === version) return true;
  return readJson<{ to?: string }>(join(home, 'update-probation.json'))?.to === version;
}

/** Called by a host that is connected to the server and on probation. `since` survives across calls from one process, so an unbroken connection reads as one long stretch. */
export function recordAlive(home: string, version: string, now: number = Date.now()): void {
  const prior = readJson<Alive>(alivePath(home));
  const since = prior && prior.pid === process.pid && prior.version === version ? prior.since : now;
  writeFileAtomicSync(
    alivePath(home),
    JSON.stringify({ version, pid: process.pid, since, at: now }),
  );
}

/**
 * Older builds skip a version only by remembering it in `host.json`, so a rollback onto one
 * must leave that note or it retries the bad version every two minutes. Delete with the builds
 * that read `lastAutoUpdateAttempt`.
 */
export function markAttemptedForOlderBuilds(home: string, version: string): void {
  const path = join(home, 'host.json');
  const state = (readJson<Record<string, unknown>>(path) ?? {}) as Record<string, unknown>;
  writeFileAtomicSync(
    path,
    `${JSON.stringify({ ...state, lastAutoUpdateAttempt: version }, null, 2)}\n`,
  );
}

export type ProbationVerdict = 'committed' | 'rolled-back' | 'no-attempt' | 'superseded';

export interface WatchdogDeps {
  home: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Put `from` back as the running version. Rejects when it cannot. */
  rollBack: (from: string) => Promise<void>;
  log: (line: string) => void;
  stableMs?: number;
  deadlineMs?: number;
}

/** Judge the update on probation: commit it, or roll back to the previous version. */
export async function runWatchdog(deps: WatchdogDeps): Promise<ProbationVerdict> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const stableMs = deps.stableMs ?? PROBATION_STABLE_MS;
  const deadlineMs = deps.deadlineMs ?? PROBATION_DEADLINE_MS;
  const report: ReportProblem = deps.log;
  const attempt = readRecord(deps.home, report).attempt;
  if (!attempt) return 'no-attempt';
  deps.log(`watching ${attempt.from} → ${attempt.to}`);

  let lastSeen = 'the new host never connected to the server';
  for (;;) {
    const current = readRecord(deps.home, report).attempt;
    // The installer failed and the host recorded it, or a newer update started: not ours to judge.
    if (!current) return 'no-attempt';
    if (current.id !== attempt.id) return 'superseded';
    const alive = readJson<Alive>(alivePath(deps.home));
    const t = now();
    if (alive && alive.version === attempt.to) {
      if (t - alive.at > ALIVE_FRESH_MS) {
        lastSeen = `the new host connected but then went silent for ${Math.round((t - alive.at) / 1000)}s`;
      } else if (alive.at - alive.since >= stableMs) {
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
        deps.log(`${attempt.to} stayed up ${Math.round(stableMs / 1000)}s — committed`);
        return 'committed';
      } else {
        lastSeen = 'the new host connected but did not stay up long enough';
      }
    }
    if (t - attempt.startedAt >= deadlineMs) break;
    await sleep(POLL_MS);
  }

  let reason = `${attempt.to} was not healthy within ${Math.round(deadlineMs / 1000)}s: ${lastSeen}`;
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
