// The process that holds the filter thread (`./filter-worker.ts`). The thread's memory bound does not protect the
// process it is in: V8 ends the whole process when one allocation goes far enough past it. Here that is this
// process and not the server.

import { startWorker } from '../db/worker-start.js';
import { FILTER_MEMORY_MB, type FilterAnswer, type FilterRequest } from './filter-protocol.js';

const send = (message: FilterAnswer): void => void process.send!(message);

const thread = startWorker(
  '../jobs/filter-worker',
  {},
  {
    maxOldGenerationSizeMb: FILTER_MEMORY_MB,
    maxYoungGenerationSizeMb: 16,
    stackSizeMb: 4,
  },
);
thread.on('message', send);
thread.on('error', (err: Error & { code?: string }) =>
  send(
    err.code === 'ERR_WORKER_OUT_OF_MEMORY'
      ? { kind: 'out-of-memory' }
      : { kind: 'broken', reason: err.message },
  ),
);
process.on('message', (request: FilterRequest) => thread.postMessage(request));
// The server has gone, and a filter that never returns would otherwise run on.
process.on('disconnect', () => process.exit());
