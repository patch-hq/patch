// What the last runs did, kept in the data folder rather than the backup location: when the location is the
// thing that is broken, this is where the failure is still recorded.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { BackupSettings, BackupStatus } from '@patch/wire';
import type { Logger } from 'pino';
import { z } from 'zod';
import { backupRoot, isInside } from './location.js';

const State = z
  .object({
    /** When the schedule started: the first backup is due one interval after it, not at once. */
    firstSeenAt: z.string().optional(),
    lastSuccessAt: z.string().optional(),
    lastFailure: z.object({ at: z.string(), message: z.string() }).optional(),
  })
  .strict();
export type BackupState = z.infer<typeof State>;

/** This file can be rebuilt by the next run, so a damaged one is reported and read as empty, not fatal. */
export function readState(file: string, log: Pick<Logger, 'error'>): BackupState {
  if (!existsSync(file)) return {};
  try {
    return State.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (err) {
    log.error({ err, file }, 'backup state is unreadable; treating it as empty');
    return {};
  }
}

export function writeState(file: string, state: BackupState): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(state));
  renameSync(`${file}.tmp`, file);
}

export function backupStatus(
  stateFile: string,
  settings: BackupSettings,
  dataDir: string,
  log: Pick<Logger, 'error'>,
): BackupStatus {
  const directory = backupRoot(settings, dataDir);
  const { firstSeenAt: _scheduleStart, ...state } = readState(stateFile, log);
  return {
    enabled: settings.enabled,
    directory,
    onDataDisk: isInside(directory, dataDir),
    ...state,
  };
}
