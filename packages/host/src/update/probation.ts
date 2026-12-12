// The facts a host on probation leaves for the watchdog to judge it by (spec/02 § Updating).
//
// The watchdog never asks the server or the running host anything: the new build writes down
// each process it starts and, once it is serving, that one is ready. Whether those processes
// are still alive is the watchdog's own question to the OS. The file belongs to one attempt, so
// facts from an earlier attempt are never read as this one's.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from '../atomicWrite.js';
import { readLegacyProbation } from './legacyProbation.js';
import { readRecord, type ReportProblem } from './record.js';

export interface Health {
  attempt: string;
  /** Pid of every process the new build started, in order. */
  starts: number[];
  /** The process that finished starting up and when. */
  ready?: { pid: number; at: number };
}

const healthPath = (home: string): string => join(home, 'update-probation.health.json');

/** The update being judged: the attempt in the record, or the one an older host left in its own file. */
export function probationOf(
  home: string,
  report: ReportProblem,
): { from: string; to: string } | undefined {
  return readRecord(home, report).attempt ?? readLegacyProbation(home);
}

export function onProbation(home: string, version: string, report: ReportProblem): boolean {
  return probationOf(home, report)?.to === version;
}

/** A damaged file is reported and read as no facts: the watchdog then waits for its backstop. */
export function readHealth(home: string, attempt: string, report: ReportProblem): Health {
  const path = healthPath(home);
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

/** Change this attempt's facts, when `version` is the build on probation. */
function note(
  home: string,
  version: string,
  report: ReportProblem,
  change: (h: Health) => Health,
): void {
  const attempt = readRecord(home, report).attempt;
  if (attempt?.to !== version) return;
  writeFileAtomicSync(
    healthPath(home),
    JSON.stringify(change(readHealth(home, attempt.id, report))),
  );
}

/** First thing a host process does, before it loads the rest of itself: a start that dies loading is still counted. */
export function recordStart(home: string, version: string, report: ReportProblem): void {
  note(home, version, report, (h) => ({ ...h, starts: [...h.starts, process.pid] }));
}

/** The control socket is listening and everything is assembled. */
export function recordReady(home: string, version: string, report: ReportProblem): void {
  note(home, version, report, (h) => ({ ...h, ready: { pid: process.pid, at: Date.now() } }));
}
