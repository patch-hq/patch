// The main thread's whole view of the database: a writer thread and a few reader threads. The main thread
// never touches SQLite, so nothing here can hold the event loop.

import type { Logger } from 'pino';
import {
  fromWireError,
  type ReaderOut,
  type WorkerConfig,
  type WorkerLike,
  type WriterOut,
} from './protocol.js';
import type { OpRef } from './registry.js';
import { ReaderPool } from './reader-pool.js';
import { startWorker } from './worker-start.js';
import { WriterClient } from './writer-client.js';

export interface DatabaseOptions {
  path: string;
  /** Module URLs that register the statements and ops this database serves. */
  modules: string[];
  readers?: number;
  /** A worker died. The database is unusable from here, so the host process should stop; see `exitOnFatal`. */
  onFatal(error: Error): void;
  /** Told how many jobs shared each commit. */
  onBatch?(size: number): void;
}

const DEFAULT_READERS = 2;

/** Resolves when the worker has opened and migrated, rejects if it could not. */
function untilReady(worker: WorkerLike): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (message: WriterOut | ReaderOut) => {
      worker.removeListener('error', reject);
      if (message.kind === 'ready') resolve();
      else if (message.kind === 'startup-failed') reject(fromWireError(message.error));
    };
    worker.once('message', settle);
    worker.once('error', reject);
  });
}

export class Database {
  private failure: Error | null = null;

  private constructor(
    private readonly writer: WriterClient,
    private readonly readers: ReaderPool,
    private readonly onFatal: (error: Error) => void,
  ) {}

  /** `modules` may be registered in this process too, which is what the query-plan test relies on. */
  static async open(options: DatabaseOptions): Promise<Database> {
    const config: WorkerConfig = { path: options.path, modules: options.modules };
    const writerWorker = startWorker('writer-worker', config);
    await untilReady(writerWorker).catch(async (error) => {
      await writerWorker.terminate();
      throw error;
    });
    const readerWorkers = Array.from({ length: options.readers ?? DEFAULT_READERS }, () =>
      startWorker('reader-worker', config),
    );
    await Promise.all(readerWorkers.map(untilReady)).catch(async (error) => {
      await Promise.all([writerWorker, ...readerWorkers].map((w) => w.terminate()));
      throw error;
    });
    const fatal = (error: Error) => db.fail(error);
    const writer = new WriterClient(writerWorker, {
      onBatch: options.onBatch ?? (() => undefined),
      onFatal: fatal,
    });
    const readers = new ReaderPool(readerWorkers, fatal);
    const db = new Database(writer, readers, options.onFatal);
    return db;
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    this.writer.rejectAll(error);
    this.readers.rejectAll(error);
    this.onFatal(error);
  }

  private check(): void {
    if (this.failure) throw new Error(`database failed: ${this.failure.message}`);
  }

  /** Resolves once the op's batch has committed and reached the disk. */
  async write<P, R>(op: OpRef<P, R>, params: P): Promise<R> {
    this.check();
    return (await this.writer.write(op, params)) as R;
  }

  /** The op's result as JSON text, ready to send. */
  async read<P>(op: OpRef<P, unknown>, params: P): Promise<string> {
    this.check();
    return this.readers.read(op, params);
  }

  async close(): Promise<void> {
    if (this.failure) return;
    await this.writer.close();
    await this.readers.close();
  }
}

/** For the server's `onFatal`: log why and stop, so the service manager starts a whole one. */
export function exitOnFatal(logger: Pick<Logger, 'fatal'>): (error: Error) => void {
  return (error) => {
    logger.fatal({ err: error }, 'database worker failed; exiting');
    process.exit(1);
  };
}
