import { join, relative, isAbsolute } from 'node:path';
import type { BackupSettings } from '@patch/wire';

/** Where snapshots go: the configured directory, or `backups` in the data folder. */
export function backupRoot(settings: BackupSettings, dataDir: string): string {
  return settings.directory === '' ? join(dataDir, 'backups') : settings.directory;
}

/** A backup inside the data folder shares its disk, so it does not survive the disk failing. */
export function isInside(dir: string, parent: string): boolean {
  const rel = relative(parent, dir);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
