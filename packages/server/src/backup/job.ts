import { statSync } from 'node:fs';
import { assertIntact, copyDatabase, copyNewBlobs, sha256File, type BlobCopy } from './files.js';

export interface SnapshotJob {
  source: string;
  file: string;
  blobsFrom: string;
  blobsTo: string;
  since: number;
}

export interface SnapshotResult {
  bytes: number;
  sha256: string;
  blobs: BlobCopy;
}

/** Copies the database, checks the copy, hashes it, then brings the backup's blobs up to date. */
export function runSnapshotJob(job: SnapshotJob): SnapshotResult {
  copyDatabase(job.source, job.file);
  assertIntact(job.file);
  return {
    bytes: statSync(job.file).size,
    sha256: sha256File(job.file),
    blobs: copyNewBlobs(job.blobsFrom, job.blobsTo, job.since),
  };
}
