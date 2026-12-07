// Archived artifacts (spec/14 § Artifacts — "Archiving"). A chat's Artifacts
// list is derived from its transcript, which is append-only, so clearing stale
// pages is a per-chat set of ids hidden from the list rather than a rewrite of
// the log. The page itself stays served: a card already in the transcript keeps
// working. State is `{ [artifactId]: archivedAtMs }`; a republish after that
// instant brings the artifact back into the list.
//
// NO FALLBACK: a malformed file throws — reading it as "nothing archived" would
// resurrect every archived page and let the next write wipe the state.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const fileFor = (artifactsDir: string, chatId: string): string =>
  join(artifactsDir, chatId, 'archived.json');

export function readArchived(artifactsDir: string, chatId: string): Record<string, number> {
  const f = fileFor(artifactsDir, chatId);
  if (!existsSync(f)) return {};
  const parsed: unknown = JSON.parse(readFileSync(f, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`artifact archive state ${f} is malformed`);
  }
  for (const v of Object.values(parsed)) {
    if (typeof v !== 'number') throw new Error(`artifact archive state ${f} is malformed`);
  }
  return parsed as Record<string, number>;
}

/** Archive (or restore) `ids`; returns the new state. Written atomically. */
export function setArchived(
  artifactsDir: string,
  chatId: string,
  ids: readonly string[],
  archived: boolean,
  now: number,
): Record<string, number> {
  const state = readArchived(artifactsDir, chatId);
  for (const id of ids) {
    if (archived) state[id] = now;
    else delete state[id];
  }
  const dir = join(artifactsDir, chatId);
  mkdirSync(dir, { recursive: true });
  const f = fileFor(artifactsDir, chatId);
  const tmp = `${f}.tmp`;
  writeFileSync(tmp, JSON.stringify(state), 'utf8');
  renameSync(tmp, f);
  return state;
}

/** True when the artifact's latest publish predates its archiving. */
export function isArchived(state: Record<string, number>, id: string, updatedAt: number): boolean {
  const at = state[id];
  return at !== undefined && updatedAt <= at;
}
