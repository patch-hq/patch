#!/usr/bin/env node
import { createCollector, TRUSTED_PROXIES } from './server.js';
import { TotalsStore } from './store.js';

const dir = process.env['COLLECTOR_DATA_DIR'];
if (!dir) throw new Error('COLLECTOR_DATA_DIR is required');
const port = Number(process.env['PORT'] ?? 8787);
const store = new TotalsStore(dir, () => new Date().toISOString().slice(0, 10));
const named = process.env['COLLECTOR_TRUSTED_PROXY'];
const trustedProxy = TRUSTED_PROXIES.find((p) => p === named);
if (named && !trustedProxy) {
  throw new Error(`COLLECTOR_TRUSTED_PROXY must be one of ${TRUSTED_PROXIES.join(', ')}`);
}
createCollector(store, trustedProxy ? { trustedProxy } : {}).listen(port, () =>
  process.stdout.write(`collector listening on ${port}\n`),
);
