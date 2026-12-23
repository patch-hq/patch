// The process JSONata runs in (`./filter.ts`). One evaluation at a time: the
// parent sends the next only after this one answers, and kills the process
// when an answer does not come.

import jsonata from 'jsonata';
import type { FilterAnswer, FilterRequest } from './filter.js';

const send = process.send?.bind(process);
if (!send) throw new Error('filter-process must be forked with an IPC channel');
const answer = (message: FilterAnswer | 'ready'): void => void send(message);

process.on('message', (request: FilterRequest) => {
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
