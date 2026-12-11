// `patch-server move --reclaim`: put a server that moved away back (spec/11 § Moving the server).

import { join } from 'node:path';
import { defaultServerHome } from '../config.js';
import { reclaim } from '../server-move/reclaim.js';

async function answering(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/healthz`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

if (!process.argv.includes('--reclaim')) {
  console.error('usage: patch-server move --reclaim');
  process.exit(2);
}
try {
  const dataDir = process.env['PATCH_DATA_DIR'] ?? join(defaultServerHome(), 'data');
  console.log(reclaim(dataDir, await answering(Number(process.env['PORT'] ?? '3970'))));
} catch (err) {
  console.error(`patch-server move: ${(err as Error).message}`);
  process.exit(1);
}
