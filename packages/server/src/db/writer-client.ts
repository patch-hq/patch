// The main thread's end of the writer. Jobs queue while a batch is in flight and go out together when it
// returns: the writer is busy or idle, and the queue is the only state between them.

import {
  fromWireError,
  type Job,
  type WorkerLike,
  type WriterIn,
  type WriterOut,
} from './protocol.js';

interface Pending {
  job: Job;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export interface WriterHooks {
  /** Called once per commit with the number of jobs that shared it. */
  onBatch(size: number): void;
  onFatal(error: Error): void;
}

export class WriterClient {
  private queue: Pending[] = [];
  private inFlight: Pending[] | null = null;
  private nextId = 0;
  private closing: { exited: Promise<void> } | null = null;

  constructor(
    private readonly worker: WorkerLike,
    private readonly hooks: WriterHooks,
  ) {
    worker.on('message', (m: WriterOut) => this.onMessage(m));
    worker.on('error', (error: Error) => hooks.onFatal(error));
    worker.on('exit', (code: number) => {
      if (!this.closing) hooks.onFatal(new Error(`database writer exited with code ${code}`));
    });
  }

  write(op: string, params: unknown): Promise<unknown> {
    if (this.closing) return Promise.reject(new Error('database is closed'));
    return new Promise((resolve, reject) => {
      this.queue.push({ job: { id: this.nextId++, op, params }, resolve, reject });
      this.pump();
    });
  }

  private send(message: WriterIn): void {
    this.worker.postMessage(message);
  }

  private pump(): void {
    if (this.inFlight) return;
    if (this.queue.length === 0) {
      if (this.closing) this.send({ kind: 'close' });
      return;
    }
    this.inFlight = this.queue;
    this.queue = [];
    this.send({ kind: 'batch', jobs: this.inFlight.map((p) => p.job) });
  }

  private onMessage(message: WriterOut): void {
    const batch = this.inFlight;
    if (message.kind === 'done' && batch) {
      this.hooks.onBatch(message.size);
      const byId = new Map(batch.map((p) => [p.job.id, p]));
      for (const result of message.results) {
        const pending = byId.get(result.id);
        if (result.ok) pending?.resolve(result.value);
        else pending?.reject(fromWireError(result.error));
      }
    } else if (message.kind === 'batch-failed' && batch) {
      for (const pending of batch) pending.reject(fromWireError(message.error));
    } else {
      return;
    }
    this.inFlight = null;
    this.pump();
  }

  /** Rejects everything that has not been answered; the writer is gone. */
  rejectAll(error: Error): void {
    for (const pending of [...(this.inFlight ?? []), ...this.queue]) pending.reject(error);
    this.inFlight = null;
    this.queue = [];
  }

  /** Finishes what is queued, checkpoints and stops the thread. */
  close(): Promise<void> {
    if (!this.closing) {
      const exited = new Promise<void>((resolve) => this.worker.once('exit', () => resolve()));
      this.closing = { exited };
      this.pump();
    }
    return this.closing.exited;
  }
}
