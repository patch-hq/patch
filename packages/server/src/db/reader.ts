// A reader thread's logic: a read-only connection that answers with the op's result already serialised, so the
// HTTP layer can send it as it is. Each op reads from one snapshot.

import { loadModules, opNamed } from './registry.js';
import { openReader } from './sqlite.js';
import {
  toWireError,
  type JobResult,
  type Job,
  type Port,
  type ReaderIn,
  type ReaderOut,
  type WorkerConfig,
} from './protocol.js';
import { Tx } from './tx.js';

function answer(tx: Tx, job: Job): JobResult {
  tx.db.exec('BEGIN');
  try {
    const op = opNamed(job.op) as (tx: Tx, params: unknown) => unknown;
    return { id: job.id, ok: true, value: JSON.stringify(op(tx, job.params) ?? null) };
  } catch (error) {
    return { id: job.id, ok: false, error: toWireError(error) };
  } finally {
    tx.db.exec('COMMIT');
  }
}

export async function serveReader(
  port: Port<ReaderIn, ReaderOut>,
  config: WorkerConfig,
): Promise<void> {
  let tx: Tx;
  try {
    await loadModules(config.modules);
    tx = new Tx(openReader(config.path));
  } catch (error) {
    port.postMessage({ kind: 'startup-failed', error: toWireError(error) });
    return;
  }
  port.on('message', (message) => {
    if (message.kind === 'close') {
      tx.db.close();
      port.postMessage({ kind: 'closed' });
      port.close();
      return;
    }
    port.postMessage({ kind: 'reply', result: answer(tx, message.job) });
  });
  port.postMessage({ kind: 'ready' });
}
