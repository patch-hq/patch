import { expect } from 'vitest';
import type { WireEvent } from '../../src/index.js';
import {
  applyEvents,
  emptyRows,
  rowsOf,
  type ChatFacts,
  type RowsState,
} from '../../src/rows/index.js';

export const FACTS: ChatFacts = { lastUpdated: 0 };

/** Apply events one batch at a time, failing on any broken invariant. */
export function build(...batches: WireEvent[][]): { state: RowsState; changes: string[][] } {
  let state = emptyRows();
  const changes: string[][] = [];
  for (const events of batches) {
    const applied = applyEvents(state, events, FACTS);
    expect(applied.problems).toEqual([]);
    state = applied.state;
    changes.push(applied.changed);
  }
  return { state, changes };
}

export const keys = (state: RowsState): string[] => rowsOf(state).map((r) => r.key);
export const kinds = (state: RowsState): string[] => rowsOf(state).map((r) => r.kind);
