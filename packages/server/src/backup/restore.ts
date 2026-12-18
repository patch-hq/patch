// Puts a snapshot back as a data folder: the database and the blobs, at the paths the manifest recorded.

import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { sha256File } from './files.js';
import { listSnapshots, type Manifest } from './manifest.js';

/** Restores snapshot `id` (default: the newest) from the backup `root` into the empty folder `target`. */
export function restoreSnapshot(root: string, target: string, id?: string): Manifest {
  const snapshots = join(root, 'snapshots');
  const all = listSnapshots(snapshots);
  const manifest = id === undefined ? all.at(-1) : all.find((m) => m.id === id);
  if (!manifest) throw new Error(`no snapshot ${id ?? 'at all'} in ${snapshots}`);
  if (existsSync(target) && readdirSync(target).length > 0) {
    throw new Error(`${target} is not empty; restore into a new folder`);
  }
  const file = join(snapshots, manifest.id, basename(manifest.database.path));
  if (sha256File(file) !== manifest.database.sha256) {
    throw new Error(`snapshot ${manifest.id} does not match its manifest`);
  }
  mkdirSync(dirname(join(target, manifest.database.path)), { recursive: true });
  cpSync(file, join(target, manifest.database.path));
  cpSync(join(root, 'blobs'), join(target, manifest.blobs.path), { recursive: true });
  return manifest;
}
