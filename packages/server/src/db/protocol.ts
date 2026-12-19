// The messages between the coordinator and its workers. Everything here crosses a thread boundary, so it is plain data.

import type { Worker } from 'node:worker_threads';

export interface WorkerConfig {
  path: string;
  /** Module URLs that register statements and ops; every worker imports them before serving. */
  modules: string[];
}

export interface WireError {
  message: string;
  code?: string;
}

export interface Job {
  id: number;
  op: string;
  params: unknown;
}

export type JobResult =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: WireError };

export type WriterIn = { kind: 'batch'; jobs: Job[] } | { kind: 'close' };
export type WriterOut =
  | { kind: 'ready' }
  | { kind: 'startup-failed'; error: WireError }
  | { kind: 'done'; size: number; results: JobResult[] }
  | { kind: 'batch-failed'; error: WireError }
  | { kind: 'closed' };

export type ReaderIn = { kind: 'read'; job: Job } | { kind: 'close' };
export type ReaderOut =
  | { kind: 'ready' }
  | { kind: 'startup-failed'; error: WireError }
  | { kind: 'reply'; result: JobResult }
  | { kind: 'closed' };

/** The worker's side of its channel: a `parentPort`, or one end of a `MessageChannel` in a test. */
export interface Port<In, Out> {
  postMessage(message: Out): void;
  on(event: 'message', listener: (message: In) => void): unknown;
  close(): void;
}

/** The coordinator's side: a `Worker`, or anything that emits the same events. */
export type WorkerLike = Pick<Worker, 'postMessage' | 'on' | 'once' | 'removeListener'>;

export function toWireError(error: unknown): WireError {
  const e = error instanceof Error ? error : new Error(String(error));
  const code = (e as { code?: unknown }).code;
  return { message: e.message, ...(typeof code === 'string' ? { code } : {}) };
}

export function fromWireError(wire: WireError): Error {
  return Object.assign(new Error(wire.message), wire.code ? { code: wire.code } : {});
}
