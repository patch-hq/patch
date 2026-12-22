// The thread JSONata runs on (`./filter.ts`). One evaluation at a time: the
// parent sends the next only after this one answers, and terminates the thread
// when an answer does not come.

import { parentPort } from 'node:worker_threads';
import jsonata from 'jsonata';
import type { FilterAnswer, FilterRequest } from './filter.js';

const port = parentPort;
if (!port) throw new Error('filter-worker must run as a worker thread');
const answer = (message: FilterAnswer | 'ready'): void => port.postMessage(message);

port.on('message', (request: FilterRequest) => {
  let compiled;
  try {
    compiled = jsonata(request.expr);
  } catch (err) {
    answer({ error: `failed to parse JSONata: ${(err as Error).message}` });
    return;
  }
  compiled.evaluate(request.data).then(
    (result) => answer({ pass: Boolean(result) }),
    (err: unknown) =>
      answer({
        error: `failed to evaluate JSONata: ${(err as { message?: string }).message ?? String(err)}`,
      }),
  );
});

answer('ready');
