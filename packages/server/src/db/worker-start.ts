// Starts a worker thread from the built `.js` beside this file, or from the `.ts` source through tsx
// (as the host does for its children, `host/src/bootResolve.ts`).

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, type ResourceLimits } from 'node:worker_threads';

/** `name` is the worker's module, relative to this directory and without its extension. */
export function startWorker(
  name: 'writer-worker' | 'reader-worker' | 'backup-worker' | '../jobs/filter-worker',
  config: object,
  resourceLimits?: ResourceLimits,
): Worker {
  const here = dirname(fileURLToPath(import.meta.url));
  const limits = resourceLimits ? { resourceLimits } : {};
  const built = join(here, `${name}.js`);
  if (existsSync(built)) return new Worker(built, { workerData: config, ...limits });
  const entry = pathToFileURL(join(here, `${name}.ts`)).href;
  return new Worker(join(here, 'ts-worker-boot.mjs'), {
    workerData: { ...config, entry },
    ...limits,
  });
}
