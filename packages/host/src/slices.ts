// Work over many items that must not hold the main thread however many there are.
//
// The loop gets control back whenever a slice has used its budget, so what runs beside it (the server
// link's heartbeat, a person's turn starting) waits for one slice and not for the whole walk. A slice
// is measured in time, not in items: an item that reads a file costs more than one that does not.

import { setImmediate as nextTurn } from 'node:timers/promises';

/** How long one slice may run before the loop is given back. */
export const SLICE_BUDGET_MS = 10;

export async function eachInSlices<T>(
  items: Iterable<T>,
  visit: (item: T) => void | Promise<void>,
  budgetMs = SLICE_BUDGET_MS,
): Promise<void> {
  let sliceStarted = performance.now();
  for (const item of items) {
    await visit(item);
    if (performance.now() - sliceStarted < budgetMs) continue;
    await nextTurn();
    sliceStarted = performance.now();
  }
}
