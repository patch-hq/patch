// The writer thread's logic: the only connection that writes. It answers a batch only after the commit, then
// checkpoints the log passively. It is idle or busy; nothing here waits on a timer.

import { loadModules } from './registry.js';
import { migrate } from './migrate.js';
import { runBatch } from './batch.js';
import { MIGRATIONS } from './schema.js';
import { openWriter } from './sqlite.js';
import {
  toWireError,
  type Port,
  type WorkerConfig,
  type WriterIn,
  type WriterOut,
} from './protocol.js';
import { Tx } from './tx.js';

export async function serveWriter(
  port: Port<WriterIn, WriterOut>,
  config: WorkerConfig,
): Promise<void> {
  let tx: Tx;
  try {
    await loadModules(config.modules);
    const db = openWriter(config.path);
    migrate(db, MIGRATIONS);
    tx = new Tx(db);
  } catch (error) {
    port.postMessage({ kind: 'startup-failed', error: toWireError(error) });
    return;
  }
  port.on('message', (message) => {
    if (message.kind === 'close') {
      tx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      tx.db.close();
      port.postMessage({ kind: 'closed' });
      port.close();
      return;
    }
    try {
      const { size, results } = runBatch(tx, message.jobs);
      port.postMessage({ kind: 'done', size, results });
    } catch (error) {
      port.postMessage({ kind: 'batch-failed', error: toWireError(error) });
    }
    tx.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  });
  port.postMessage({ kind: 'ready' });
}
