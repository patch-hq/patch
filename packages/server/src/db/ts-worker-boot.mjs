// Source-mode worker entry: node does not map `.js` imports to `.ts` in a worker, so tsx is registered here
// before the real entry loads. Built workers (`.js`) never come through this file.

import { register } from 'tsx/esm/api';
import { workerData } from 'node:worker_threads';

register();
await import(workerData.entry);
