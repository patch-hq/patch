// What the previous build's watchdog reads: a connected-host heartbeat and, after a rollback,
// the `lastAutoUpdateAttempt` note. Both are removed in the next release.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from '../atomicWrite.js';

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

/** The probation an older host recorded in its own file. */
export function readLegacyProbation(home: string): { from: string; to: string } | undefined {
  return readJson<{ from: string; to: string }>(join(home, 'update-probation.json'));
}

/** `since` survives across calls from one process, so an unbroken connection reads as one long stretch. */
export function recordAlive(home: string, version: string, now: number = Date.now()): void {
  const prior = readJson<Alive>(alivePath(home));
  const since = prior && prior.pid === process.pid && prior.version === version ? prior.since : now;
  writeFileAtomicSync(
    alivePath(home),
    JSON.stringify({ version, pid: process.pid, since, at: now }),
  );
}

export function markAttemptedForOlderBuilds(home: string, version: string): void {
  const path = join(home, 'host.json');
  const state = readJson<Record<string, unknown>>(path) ?? {};
  writeFileAtomicSync(
    path,
    `${JSON.stringify({ ...state, lastAutoUpdateAttempt: version }, null, 2)}\n`,
  );
}
