import { parentPort, workerData } from 'node:worker_threads';
import type { Port, ReaderIn, ReaderOut, WorkerConfig } from './protocol.js';
import { serveReader } from './reader.js';

await serveReader(parentPort as Port<ReaderIn, ReaderOut>, workerData as WorkerConfig);
