#!/usr/bin/env node
import { createCollector } from './server.js';
import { TotalsStore } from './store.js';

const dir = process.env['COLLECTOR_DATA_DIR'];
if (!dir) throw new Error('COLLECTOR_DATA_DIR is required');
const port = Number(process.env['PORT'] ?? 8787);
const store = new TotalsStore(dir, () => new Date().toISOString().slice(0, 10));
createCollector(store).listen(port, () => process.stdout.write(`collector listening on ${port}\n`));
