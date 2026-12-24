// The thread JSONata runs on, inside the filter process (`./filter-process.ts`).
// One evaluation at a time: the server sends the next only after this one
// answers, and kills the process when an answer does not come.

import { parentPort } from 'node:worker_threads';
import jsonata from 'jsonata';
import type { FilterAnswer, FilterRequest } from './filter-protocol.js';

const port = parentPort;
if (!port) throw new Error('filter-worker must run as a worker thread');
const answer = (message: FilterAnswer): void => port.postMessage(message);

port.on('message', (request: FilterRequest) => {
  let compiled;
  try {
    compiled = jsonata(request.expr);
  } catch (err) {
    answer({ kind: 'error', error: `failed to parse JSONata: ${(err as Error).message}` });
    return;
  }
  compiled.evaluate(request.data).then(
    (result) => answer({ kind: 'result', pass: Boolean(result) }),
    (err: unknown) =>
      answer({
        kind: 'error',
        error: `failed to evaluate JSONata: ${(err as { message?: string }).message ?? String(err)}`,
      }),
  );
});

answer({ kind: 'ready' });
