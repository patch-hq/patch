// Starts a database worker from the built `.js` beside this file, or from the `.ts` source through tsx
// (as the host does for its children, `host/src/bootResolve.ts`).

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { WorkerConfig } from './protocol.js';

export function startWorker(name: 'writer-worker' | 'reader-worker', config: WorkerConfig): Worker {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = join(here, `${name}.js`);
  if (existsSync(built)) return new Worker(built, { workerData: config });
  const entry = pathToFileURL(join(here, `${name}.ts`)).href;
  return new Worker(join(here, 'ts-worker-boot.mjs'), { workerData: { ...config, entry } });
}
