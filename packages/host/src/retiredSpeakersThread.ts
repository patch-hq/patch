// What the retired Speakers thread left in the Patch home (spec/06: the
// Speakers thread does not exist; voice devices talk to the Manager).
//
// The thread ran in `<patch home>/threads/speakers`. The host created an empty
// CLAUDE.md there and a broadcasts.jsonl beside it, and the person may have
// written into either. The folder is removed when everything in it is empty;
// one holding anything else is left alone and said so, since what is in it
// is theirs to delete.

import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';

export function retiredSpeakersFolder(patchHome: string): string {
  return join(patchHome, 'threads', 'speakers');
}

/** Remove the retired Speakers thread's folder if it holds nothing. Returns what happened. */
export function removeRetiredSpeakersFolder(
  patchHome: string,
  logger: Pick<Logger, 'info' | 'warn'>,
): 'absent' | 'removed' | 'kept' {
  const folder = retiredSpeakersFolder(patchHome);
  if (!existsSync(folder)) return 'absent';
  const entries = readdirSync(folder);
  const occupied = entries.filter((name) => statSync(join(folder, name)).size > 0);
  if (occupied.length > 0) {
    logger.warn(
      { folder, entries: occupied },
      'the retired Speakers thread folder still holds files; left for you to delete',
    );
    return 'kept';
  }
  rmSync(folder, { recursive: true });
  logger.info({ folder }, 'removed the retired Speakers thread folder');
  return 'removed';
}
