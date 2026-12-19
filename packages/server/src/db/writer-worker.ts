import { parentPort, workerData } from 'node:worker_threads';
import type { Port, WorkerConfig, WriterIn, WriterOut } from './protocol.js';
import { serveWriter } from './writer.js';

await serveWriter(parentPort as Port<WriterIn, WriterOut>, workerData as WorkerConfig);
