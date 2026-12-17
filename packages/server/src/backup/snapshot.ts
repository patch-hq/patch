// One snapshot: in a worker thread, copy the database from a single read snapshot, check the copy and bring the
// blobs up to date; then name it. The directory is renamed into place only once its manifest is written.

import { mkdirSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fromWireError } from '../db/protocol.js';
import { startWorker } from '../db/worker-start.js';
import { listSnapshots, MANIFEST_FILE, type Manifest } from './manifest.js';
import type { SnapshotJob, SnapshotResult } from './job.js';

const SPACE_MARGIN = 1.1;

export interface SnapshotTarget {
  /** Where this account's snapshots and blobs go. */
  root: string;
  dataDir: string;
  /** Relative to `dataDir`. */
  databasePath: string;
  blobsPath: string;
}

function runJob(job: SnapshotJob): Promise<SnapshotResult> {
  const worker = startWorker('backup-worker', job);
  return new Promise<SnapshotResult>((resolve, reject) => {
    worker.once(
      'message',
      (m: { ok: true; value: SnapshotResult } | { ok: false; error: never }) =>
        m.ok ? resolve(m.value) : reject(fromWireError(m.error)),
    );
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`backup worker exited with code ${code}`)));
  }).finally(() => void worker.terminate());
}

export async function takeSnapshot(target: SnapshotTarget, now: Date): Promise<Manifest> {
  const source = join(target.dataDir, target.databasePath);
  const snapshots = join(target.root, 'snapshots');
  const id = now.toISOString().replace(/:/g, '-');
  const staging = join(snapshots, `.tmp-${id}`);
  const file = join(staging, basename(target.databasePath));
  mkdirSync(staging, { recursive: true });
  try {
    const free = statfsSync(target.root);
    if (free.bavail * free.bsize < statSync(source).size * SPACE_MARGIN) {
      throw new Error(`not enough free space in ${target.root} for a copy of the database`);
    }
    const previous = listSnapshots(snapshots).at(-1);
    const result = await runJob({
      source,
      file,
      blobsFrom: join(target.dataDir, target.blobsPath),
      blobsTo: join(target.root, 'blobs'),
      since: previous?.blobs.newestMs ?? 0,
    });
    const manifest: Manifest = {
      version: 1,
      id,
      createdAt: now.toISOString(),
      database: { path: target.databasePath, bytes: result.bytes, sha256: result.sha256 },
      blobs: { path: target.blobsPath, ...result.blobs },
    };
    writeFileSync(join(staging, MANIFEST_FILE), JSON.stringify(manifest, null, 2));
    renameSync(staging, join(snapshots, id));
    return manifest;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}
