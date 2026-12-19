// What a snapshot directory says about itself. A directory without a manifest is not a snapshot: the manifest
// is the last thing written and the directory is renamed into place after it.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const MANIFEST_FILE = 'manifest.json';

export const Manifest = z
  .object({
    version: z.literal(1),
    id: z.string().min(1),
    createdAt: z.string(),
    /** The live paths, relative to the data folder, so a restore rebuilds the same layout. */
    database: z.object({
      path: z.string().min(1),
      bytes: z.number().int().nonnegative(),
      sha256: z.string().length(64),
    }),
    /** The blobs that existed when this snapshot finished: how many, and the newest one's modified time. */
    blobs: z.object({
      path: z.string().min(1),
      count: z.number().int().nonnegative(),
      newestMs: z.number().nonnegative(),
    }),
  })
  .strict();
export type Manifest = z.infer<typeof Manifest>;

export function readManifest(snapshotDir: string): Manifest {
  return Manifest.parse(JSON.parse(readFileSync(join(snapshotDir, MANIFEST_FILE), 'utf8')));
}

/** Every complete snapshot, oldest first. A directory that is neither a snapshot nor a leftover throws. */
export function listSnapshots(snapshotsDir: string): Manifest[] {
  let names: string[];
  try {
    names = readdirSync(snapshotsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter((name) => !name.startsWith('.'))
    .sort()
    .map((name) => readManifest(join(snapshotsDir, name)));
}
