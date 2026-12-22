// The update record: the one file (`~/.patch/update.json`) that says what this host is
// updating to, how far it got, and how the last attempt ended. Everything an update shows
// or decides is derived from it.
//
// Writers are sequential by construction (the host, then the installer it starts, then the
// new host or the watchdog), but the new host starts while the installer is still settling,
// so a write takes a short lock rather than trusting that.
//
// The record is re-derivable (a missing one is an update with no history), so a damaged
// file is reported loudly, set aside, and read as empty. It never stops the host.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { privateDir } from '@patch/wire/private-dir';
import { join } from 'node:path';
import type { UPDATE_CODES, UPDATE_PHASES, UPDATE_RESULTS } from '@patch/wire';
import { writeFileAtomicSync } from '../atomicWrite.js';

export type UpdatePhase = (typeof UPDATE_PHASES)[number];
export type UpdateResult = (typeof UPDATE_RESULTS)[number];
export type UpdateCode = (typeof UPDATE_CODES)[number];

export interface UpdateOutcome {
  attemptId: string;
  version: string;
  at: number;
  result: UpdateResult;
  kind?: 'transient' | 'permanent';
  /** Absent when the update succeeded. */
  code?: UpdateCode;
  message: string;
}

export interface UpdateRecord {
  v: 1;
  /** The newest published build for this host. */
  wanted?: string;
  /** The attempt in flight. */
  attempt?: {
    id: string;
    from: string;
    to: string;
    startedAt: number;
    phase: UpdatePhase;
    /** The installer it started, so a restart can tell a live one from a dead one. */
    installerPid?: number;
  };
  outcome?: UpdateOutcome;
  /** How the post-activation tasks of the last update went. */
  tasks?: Record<string, { ok: boolean; message?: string; at: number }>;
  /** Attempts for `wanted`; starts again when `wanted` changes. */
  attempts: number;
  /** When this `wanted` first failed or was held: the stuck clock. */
  since?: number;
  nextRetryAt?: number;
}

export const emptyRecord = (): UpdateRecord => ({ v: 1, attempts: 0 });

export const updateRecordPath = (patchHome: string): string => join(patchHome, 'update.json');

/** What is said when the file cannot be read; the host logs it, the installer writes it to its own log. */
export type ReportProblem = (message: string) => void;

export function readRecord(patchHome: string, report: ReportProblem): UpdateRecord {
  const path = updateRecordPath(patchHome);
  if (!existsSync(path)) return emptyRecord();
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<UpdateRecord>;
    if (parsed.v !== 1 || typeof parsed.attempts !== 'number')
      throw new Error('not an update record');
    return parsed as UpdateRecord;
  } catch (err) {
    const aside = `${path}.corrupt-${Date.now()}`;
    renameSync(path, aside);
    report(
      `${path} is unreadable (${(err as Error).message}); set aside as ${aside} and starting empty`,
    );
    return emptyRecord();
  }
}

const LOCK_STALE_MS = 10_000;

async function withLock<T>(patchHome: string, body: () => T): Promise<T> {
  const lock = `${updateRecordPath(patchHome)}.lock`;
  privateDir(patchHome);
  for (let waited = 0; ; waited += 25) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
        rmSync(lock, { recursive: true, force: true });
      } else if (waited > LOCK_STALE_MS) {
        throw new Error(`${lock} is held and not released`);
      } else {
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  }
  try {
    return body();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Read, change and write the record as one step, and return what was written. */
export function updateRecord(
  patchHome: string,
  report: ReportProblem,
  change: (current: UpdateRecord) => UpdateRecord,
): Promise<UpdateRecord> {
  return withLock(patchHome, () => {
    const next = change(readRecord(patchHome, report));
    writeFileAtomicSync(updateRecordPath(patchHome), `${JSON.stringify(next, null, 2)}\n`);
    return next;
  });
}
