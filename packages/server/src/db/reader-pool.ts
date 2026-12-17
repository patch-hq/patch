// The main thread's end of the readers. A read goes to the reader with the fewest in flight.

import { fromWireError, type ReaderIn, type ReaderOut, type WorkerLike } from './protocol.js';

interface Pending {
  resolve(json: string): void;
  reject(error: Error): void;
}

interface Reader {
  worker: WorkerLike;
  pending: Map<number, Pending>;
}

export class ReaderPool {
  private readonly readers: Reader[];
  private nextId = 0;
  private closing: Promise<void> | null = null;
  private onIdle: (() => void) | null = null;

  constructor(workers: WorkerLike[], onFatal: (error: Error) => void) {
    this.readers = workers.map((worker) => {
      const reader: Reader = { worker, pending: new Map() };
      worker.on('message', (m: ReaderOut) => this.onMessage(reader, m));
      worker.on('error', (error: Error) => onFatal(error));
      worker.on('exit', (code: number) => {
        if (!this.closing) onFatal(new Error(`database reader exited with code ${code}`));
      });
      return reader;
    });
  }

  read(op: string, params: unknown): Promise<string> {
    if (this.closing) return Promise.reject(new Error('database is closed'));
    const reader = this.readers.reduce((a, b) => (b.pending.size < a.pending.size ? b : a));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      reader.pending.set(id, { resolve, reject });
      reader.worker.postMessage({ kind: 'read', job: { id, op, params } } satisfies ReaderIn);
    });
  }

  private onMessage(reader: Reader, message: ReaderOut): void {
    if (message.kind !== 'reply') return;
    const { result } = message;
    const pending = reader.pending.get(result.id);
    reader.pending.delete(result.id);
    if (result.ok) pending?.resolve(result.value as string);
    else pending?.reject(fromWireError(result.error));
    if (this.onIdle && this.readers.every((r) => r.pending.size === 0)) this.onIdle();
  }

  rejectAll(error: Error): void {
    for (const reader of this.readers) {
      for (const pending of reader.pending.values()) pending.reject(error);
      reader.pending.clear();
    }
  }

  /** Answers what is in flight, then stops the threads. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      if (this.readers.some((r) => r.pending.size > 0)) {
        await new Promise<void>((resolve) => (this.onIdle = resolve));
      }
      await Promise.all(
        this.readers.map(
          ({ worker }) =>
            new Promise<void>((resolve) => {
              worker.once('exit', () => resolve());
              worker.postMessage({ kind: 'close' } satisfies ReaderIn);
            }),
        ),
      );
    })();
    return this.closing;
  }
}
