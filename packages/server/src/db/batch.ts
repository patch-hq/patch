// One transaction for whatever has queued: a single commit, so a single sync, however many jobs share it.
// Each job runs under its own savepoint, so one that throws takes only itself out.

import { opNamed } from './registry.js';
import { toWireError, type Job, type JobResult } from './protocol.js';
import type { Tx } from './tx.js';

export interface BatchOutcome {
  /** How many jobs shared the commit. */
  size: number;
  results: JobResult[];
}

function runJob(tx: Tx, job: Job): JobResult {
  tx.db.exec('SAVEPOINT job');
  try {
    const value = (opNamed(job.op) as (tx: Tx, params: unknown) => unknown)(tx, job.params);
    tx.db.exec('RELEASE job');
    return { id: job.id, ok: true, value };
  } catch (error) {
    tx.db.exec('ROLLBACK TO job; RELEASE job');
    return { id: job.id, ok: false, error: toWireError(error) };
  }
}

/** Throws if the commit fails; then nothing in the batch happened. */
export function runBatch(tx: Tx, jobs: Job[]): BatchOutcome {
  tx.db.exec('BEGIN IMMEDIATE');
  try {
    const results = jobs.map((job) => runJob(tx, job));
    tx.db.exec('COMMIT');
    return { size: jobs.length, results };
  } catch (error) {
    tx.db.exec('ROLLBACK');
    throw error;
  }
}
