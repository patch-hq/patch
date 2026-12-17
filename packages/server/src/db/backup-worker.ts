import { parentPort, workerData } from 'node:worker_threads';
import { runSnapshotJob, type SnapshotJob } from '../backup/job.js';
import { toWireError } from './protocol.js';

try {
  parentPort?.postMessage({ ok: true, value: runSnapshotJob(workerData as SnapshotJob) });
} catch (error) {
  parentPort?.postMessage({ ok: false, error: toWireError(error) });
}
