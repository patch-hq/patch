// What the server and its filter process say to each other.

/** The memory one evaluation may use: a filter that builds more than this is stopped. */
export const FILTER_MEMORY_MB = 64;

export interface FilterRequest {
  expr: string;
  data: unknown;
}

export type FilterAnswer =
  | { kind: 'ready' }
  | { kind: 'result'; pass: boolean }
  | { kind: 'error'; error: string }
  /** The thread died; the process takes no more work. */
  | { kind: 'out-of-memory' }
  | { kind: 'broken'; reason: string };
